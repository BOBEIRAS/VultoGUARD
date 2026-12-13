import { ButtonStyle, ChannelType, ComponentType, GatewayDispatchEvents, InteractionType, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes, SelectMenuDefaultValueType, TextInputStyle, type APIContainerComponent, type APIInteractionDataResolvedChannel, type APIModalInteractionResponseCallbackData, type APISelectMenuOption, type RESTPostAPIChannelMessageJSONBody, type APITextDisplayComponent } from "discord-api-types/v10";
import type { EventHandler } from "./events";
import type { HoneypotConfig } from "../utils/db";
import { honeypotWarningMessage, defaultHoneypotWarningMessage, defaultHoneypotUserDMMessage, defaultLogActionMessage, logActionMessage, honeypotUserDMMessage, defaultHoneypotUserDMMessageReinvitePart, statsMessage } from "../utils/messages";
import { channelWarmerExperiment, randomChannelNameExperiment } from "../cron/experiments";
import getBadWords from "../utils/bad-words.macro" with { type: "macro" };
import { HAS_MESSAGE_INTENT } from "../utils/constants";
import { getCommandIdCache, getGuildInfo, removeFromDeleteMessageCache } from "../utils/cache";
import { DiscordAPIError } from "@discordjs/rest";
import { styleText } from "node:util";
import { getDiscordDate, hasPermission, trim } from "../utils/tools";
import type { CreateInteractionResponseOptions } from "@discordjs/core";
import { errorfulChannels } from "./message-create";

const badWords = getBadWords() as any as Awaited<ReturnType<typeof getBadWords>>;
const containsBadWord = (text: string): string | null => {
    const inputWords = text.toLowerCase().replace(/[^a-z0-9]/gi, ' ').split(/\W+/).filter(Boolean);
    return inputWords.find(word => badWords.includes(word)) || null;
}


const handler: EventHandler<GatewayDispatchEvents.InteractionCreate> = {
    event: GatewayDispatchEvents.InteractionCreate,
    handler: async ({ data: interaction, api, redis, db, gateway }) => {
        const guildId = interaction.guild_id;
        const userId = interaction.member?.user.id || interaction.user?.id;
        if (!userId) return console.error("No user ID found in interaction, skipping????");
        const userContextHash = Bun.hash(guildId + interaction.application_id + userId).toString(16);

        try {
            // slash command handler: show modal
            if (guildId && interaction.type === InteractionType.ApplicationCommand && interaction.data.name === "vulto-guard") {
                const result = await db.getConfigWithChannels(guildId);
                const config: HoneypotConfig = result?.config ?? {
                    guild_id: guildId,
                    log_channel_id: null,
                    action: 'softban',
                    experiments: []
                };
                const channels = result?.channels ?? [];

                // some experiments we should only show to "power users" that may need it after seeing issues & not just clicking everything
                const hasHoneypotHistory = await db.getGuildHasHoneypotHistory(guildId);
                const manyHoneypots = config.experiments.includes("many-honeypots");

                const options = ([
                    HAS_MESSAGE_INTENT && { label: "Reencaminhar mensagem", value: "forward-message", description: "Enviar a mensagem detetada para o canal de registos", default: config.experiments.includes("forward-message") },
                    { label: "Convite de regresso", value: "reinvite", description: "Incluir na mensagem privada um convite para regressar", default: config.experiments.includes("reinvite") },
                    { label: "Aplicar também timeout", value: "timeout-first", description: "Aplicar timeout de 1 hora para limitar atividade após regressar", default: config.experiments.includes("timeout-first") },
                    { label: "Aviso no canal", value: "warning-msg", description: "Publicar um aviso no canal armadilha", default: !config.experiments.includes("no-warning-msg") },
                    { label: "Mensagem privada", value: "dm", description: "Enviar uma mensagem privada a quem acionou a armadilha", default: !config.experiments.includes("no-dm") },
                ] satisfies (APISelectMenuOption | false)[]).filter(e => !!e);

                const experiments = ([
                    { label: "💡 Apagar apenas mensagens mais recentes", value: "only-recent-delete", description: "Apagar apenas as mensagens dos últimos 15 minutos, em vez de 1 hora", default: config.experiments.includes("only-recent-delete") },
                    { label: "Manter canal ativo", value: "channel-warmer", description: "Manter o canal armadilha ativo (diariamente)", default: config.experiments.includes("channel-warmer") },
                    { label: "Nome aleatório do canal", value: "random-channel-name", description: "Alterar diariamente o nome do canal armadilha", default: config.experiments.includes("random-channel-name") },
                    { label: "Nome aleatório do canal (caótico)", value: "random-channel-name-chaos", description: "Alterar diariamente o nome do canal para caracteres aleatórios", default: config.experiments.includes("random-channel-name-chaos") },
                    { label: "💡 Vários canais armadilha", value: "many-honeypots", description: "Permitir vários canais; depois de guardar, executa novamente /vulto-guard para os configurar", default: config.experiments.includes("many-honeypots") },
                    hasHoneypotHistory && { label: "⚙️ Recriar canal", value: "recreate-channel", description: "Recriar diariamente o canal; as mensagens não são preservadas", default: config.experiments.includes("recreate-channel") },
                    HAS_MESSAGE_INTENT && hasHoneypotHistory && { label: "⚙️ Garantir eliminação de mensagens", value: "ensure-msg-delete", description: "Procurar e apagar mensagens restantes 2 minutos após a moderação", default: config.experiments.includes("ensure-msg-delete") },
                ] satisfies (APISelectMenuOption | false)[]).filter(e => !!e);

                const modal: APIModalInteractionResponseCallbackData = {
                    title: "Configuração do Vulto Guard",
                    custom_id: `honeypot_config_modal:${userContextHash}`,
                    components: [
                        {
                            type: ComponentType.Label,
                            label: `Canal${manyHoneypots ? "is" : ""} armadilha`,
                            description: `Qualquer mensagem ${manyHoneypots ? "nestes canais" : "neste canal"} desencadeia a ação de moderação configurada.`,
                            component: {
                                type: ComponentType.ChannelSelect,
                                custom_id: "honeypot_channel",
                                min_values: 1,
                                max_values: manyHoneypots ? 10 : 1,
                                placeholder: `Seleciona ${manyHoneypots ? "os canais" : "o canal"} armadilha`,
                                channel_types: [ChannelType.GuildText, ChannelType.GuildVoice],
                                default_values: channels.length > 0 ? channels.slice(0, manyHoneypots ? 10 : 1).map(c => ({ id: c.channel_id, type: SelectMenuDefaultValueType.Channel })) : undefined,
                                required: true,
                            }
                        },
                        {
                            type: ComponentType.Label,
                            label: "Canal privado de registos",
                            description: "Obrigatório. Escolhe um canal visível apenas à equipa para registar mensagens, IDs e ações de moderação.",
                            component: {
                                type: ComponentType.ChannelSelect,
                                custom_id: "log_channel",
                                min_values: 1,
                                max_values: 1,
                                placeholder: "Seleciona o canal de registos",
                                channel_types: [ChannelType.GuildText, ChannelType.PublicThread, ChannelType.PrivateThread],
                                default_values: config.log_channel_id ? [{ id: config.log_channel_id, type: SelectMenuDefaultValueType.Channel }] : undefined,
                                required: false,
                            }
                        },
                        {
                            type: ComponentType.Label,
                            label: "Ação de moderação",
                            description: "O que deve acontecer ao autor da mensagem?",
                            component: {
                                type: ComponentType.RadioGroup,
                                custom_id: "honeypot_action",
                                options: [
                                    { label: "Softban (recomendado)", value: "softban", description: "Banir e desbanir imediatamente para apagar mensagens da última hora", default: config.action === "softban" || (config.action as any) === "kick" || !config.action || !config.log_channel_id },
                                    { label: "Banimento permanente", value: "ban", description: "Banir permanentemente e apagar mensagens da última hora", default: config.action === "ban" },
                                    { label: "Desativado", value: "disabled", default: config.action === "disabled" && !!config.log_channel_id }
                                ],
                                required: true,
                            }
                        },
                        {
                            type: ComponentType.Label,
                            label: "Opções",
                            // description: "Some extra choices to make",
                            component: {
                                type: ComponentType.CheckboxGroup,
                                custom_id: "honeypot_options",
                                // placeholder: "Select options to enable",
                                options: options,
                                min_values: 0,
                                max_values: options.length,
                                required: false,
                            }
                        },
                        {
                            type: ComponentType.Label,
                            label: "Funcionalidades opcionais",
                            // description: "Some optional experimental features to try out",
                            component: {
                                type: ComponentType.StringSelect,
                                custom_id: "honeypot_experiments",
                                placeholder: "Seleciona funcionalidades opcionais",
                                options: experiments,
                                min_values: 0,
                                max_values: experiments.length,
                                required: false,
                            }
                        }
                    ]
                };
                await api.interactions.createModal(interaction.id, interaction.token, modal);
                return;
            }

            // modal submit handler: update config from modal values
            else if (guildId && interaction.type === InteractionType.ModalSubmit && interaction.data.custom_id === `honeypot_config_modal:${userContextHash}`) {
                const newConfig: HoneypotConfig = {
                    guild_id: guildId,
                    log_channel_id: null,
                    action: 'softban',
                    experiments: []
                }
                let selectedChannelIds: string[] = [];

                let deferredPromise = false as false | Promise<true>;
                const deferTimeout = setTimeout(() => {
                    deferredPromise = api.interactions.defer(interaction.id, interaction.token).then(() => true);
                }, 2500 - (Date.now() - getDiscordDate(interaction.id)));

                const interactionReply = async (body: CreateInteractionResponseOptions) => {
                    if (await deferredPromise) {
                        return api.interactions.editReply(interaction.application_id, interaction.token, body);
                    }
                    clearTimeout(deferTimeout);
                    return api.interactions.reply(interaction.id, interaction.token, body);
                };

                for (const label of interaction.data.components) {
                    if (label.type !== ComponentType.Label) continue;
                    const c = (label).component ?? label;
                    if (!c) continue;

                    if (c.type === ComponentType.ChannelSelect) {
                        if (c.custom_id === "honeypot_channel" && Array.isArray(c.values) && c.values.length > 0) {
                            selectedChannelIds.push(...c.values);
                        }
                        if (c.custom_id === "log_channel" && Array.isArray(c.values) && c.values.length > 0) {
                            newConfig.log_channel_id = c.values[0]!;
                        }
                    }
                    if (c.type === ComponentType.RadioGroup) {
                        if (c.custom_id === "honeypot_action" && c.value) {
                            if (["softban", "kick", "ban", "disabled"].includes(c.value)) newConfig.action = c.value as any;
                        }
                    }
                    if (c.type === ComponentType.CheckboxGroup) {
                        if (c.custom_id === "honeypot_options" && Array.isArray(c.values)) {
                            for (const val of c.values) {
                                if (["forward-message", "reinvite", "timeout-first"].includes(val)) {
                                    newConfig.experiments.push(val as any);
                                }
                            }
                            if (!c.values.includes("warning-msg")) newConfig.experiments.push("no-warning-msg");
                            if (!c.values.includes("dm")) newConfig.experiments.push("no-dm");
                        }
                    }
                    if (c.type === ComponentType.StringSelect) {
                        if (c.custom_id === "honeypot_experiments" && Array.isArray(c.values)) {
                            for (const val of c.values) {
                                if (["random-channel-name", "random-channel-name-chaos", "channel-warmer", "recreate-channel", "only-recent-delete", "many-honeypots", "ensure-msg-delete"].includes(val)) {
                                    newConfig.experiments.push(val as any);
                                }
                            }
                        }
                    }
                }

                if (selectedChannelIds.length === 0) {
                    await interactionReply({
                        content: "É necessário selecionar pelo menos um canal armadilha. Não foram efetuadas alterações.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                // if not using many honeypots experiment, then just use first
                if (selectedChannelIds.length > 1 && !newConfig.experiments.includes("many-honeypots")) {
                    selectedChannelIds = selectedChannelIds.slice(0, 1);
                }

                const prev = await db.getConfigWithChannels(guildId);
                const prevConfig = prev?.config ?? null;
                const prevChannels = prev?.channels ?? [];
                const prevChannelIds = new Set(prevChannels.map(c => c.channel_id));
                const addedChannels = selectedChannelIds.filter(id => !prevChannelIds.has(id));
                const removedChannels = prevChannels.filter(c => !selectedChannelIds.includes(c.channel_id));
                const logChanged = newConfig.log_channel_id !== prevConfig?.log_channel_id;

                // pretty reasonable requests to ensure user can even do said actions
                const permissionIssues = validateConfigPermissions(
                    newConfig,
                    selectedChannelIds,
                    interaction.data.resolved?.channels,
                    interaction.member?.permissions,
                    interaction.app_permissions,
                );
                if (permissionIssues.length > 0) {
                    await interactionReply({
                        content: (permissionIssues.length > 1 ? permissionIssues.map(e => `- ${e}`).join("\n") : permissionIssues[0])
                            + "\n-# No settings have been changed.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                // if honeypot channel changed or current honeypot msg is invalid, create new honeypot message
                // otherwise try to edit it with latest data
                // but if either fail, then let user know its broken sadly
                const msgIds = new Map<string, string | null>();
                if (!newConfig.experiments.includes("no-warning-msg")) {
                    const customMessages = await db.getHoneypotMessages(guildId);

                    for (const channelId of selectedChannelIds) {
                        const count = await db.getModeratedCount(guildId, selectedChannelIds.length > 1 ? channelId : null);
                        const messageBody = honeypotWarningMessage(count, newConfig.action, customMessages?.warning_message);
                        const prevMatch = prevChannels.find(c => c.channel_id === channelId) ?? null;
                        try {
                            if (!prevMatch?.msg_id) {
                                const msg = await api.channels.createMessage(channelId, messageBody);
                                msgIds.set(channelId, msg.id);
                            } else {
                                try {
                                    await api.channels.editMessage(channelId, prevMatch.msg_id, messageBody);
                                    msgIds.set(channelId, prevMatch.msg_id);
                                } catch {
                                    const msg = await api.channels.createMessage(channelId, messageBody);
                                    msgIds.set(channelId, msg.id);
                                }
                            }
                        } catch (err) {
                            if (err instanceof DiscordAPIError && (err.code == RESTJSONErrorCodes.MissingAccess || err.code == RESTJSONErrorCodes.MissingPermissions)) {
                                console.log(styleText("dim", `Error creating/editing honeypot message (interaction handler): ${err}`));
                                await interactionReply({
                                    content: `Não tenho acesso ao canal armadilha <#${channelId}>. Confirma que tenho as permissões Ver canal e Enviar mensagens e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                    allowed_mentions: {},
                                    flags: MessageFlags.Ephemeral,
                                });
                            } else {
                                console.log(`Error creating/editing honeypot message (interaction handler): ${err}`);
                                await interactionReply({
                                    content: `Ocorreu um problema ao configurar o canal armadilha <#${channelId}>. Confirma as minhas permissões e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                    allowed_mentions: {},
                                    flags: MessageFlags.Ephemeral,
                                });
                            }
                            for (const [cid, mid] of msgIds) {
                                // only delete the message if it was created in this setup attempt (ie keep valid ones)
                                if (prevChannels.find(c => c.channel_id === cid)?.msg_id === mid) continue;
                                if (mid) api.channels.deleteMessage(cid, mid).catch(() => null);
                            }
                            return;
                        }
                    }

                    for (const ch of removedChannels) {
                        if (ch.msg_id) api.channels.deleteMessage(ch.channel_id, ch.msg_id).catch(() => null);
                    }
                } else {
                    // they didn’t want honeypot msg, so delete old ones if exists
                    for (const channel of prevChannels) {
                        if (channel.msg_id) api.channels.deleteMessage(channel.channel_id, channel.msg_id).catch(() => null);
                    }
                }

                if (logChanged && newConfig.log_channel_id) {
                    try {
                        await api.channels.createMessage(newConfig.log_channel_id, {
                            content: `O Vulto Guard está configurado em ${selectedChannelIds.map(id => `<#${id}>`).join(", ")}. Este canal receberá os registos de moderação.`,
                            allowed_mentions: {},
                        });
                    } catch (err) {
                        // clean up just created honeypot message if log channel fails (because user might think it's fully set up otherwise)
                        for (const [cid, mid] of msgIds) {
                            if (mid) api.channels.deleteMessage(cid, mid).catch(() => null);
                        }

                        if (err instanceof DiscordAPIError && (err.code == RESTJSONErrorCodes.MissingAccess || err.code == RESTJSONErrorCodes.MissingPermissions)) {
                            console.log(styleText('dim', `Error sending test message to log channel (interaction handler): ${err}`));
                            await interactionReply({
                                content: `Não tenho acesso ao canal de registos <#${newConfig.log_channel_id}>. Confirma que tenho as permissões Ver canal e Enviar mensagens e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                allowed_mentions: {},
                                flags: MessageFlags.Ephemeral,
                            });
                        } else {
                            console.log(`Error sending test message to log channel (interaction handler): ${err}`);
                            await interactionReply({
                                content: `Ocorreu um problema ao enviar a mensagem de teste para o canal de registos <#${newConfig.log_channel_id}>. Confirma as minhas permissões e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                flags: MessageFlags.Ephemeral,
                                allowed_mentions: {},
                            });
                        }
                        return;
                    }
                }

                let inviteCode = null as string | null;
                if (newConfig.experiments.includes("reinvite") && (!prevConfig?.experiments.includes("reinvite") || addedChannels.length > 0)) {
                    const inviteChannelId = selectedChannelIds[0]!;
                    try {
                        const invite = await api.channels.createInvite(inviteChannelId, {
                            max_age: 0,
                            max_uses: 0,
                            unique: false,
                        }, {
                            reason: "Creating invite for reinvite experiment",
                            signal: AbortSignal.timeout(20_000),
                        });
                        inviteCode = invite.code;
                    } catch (err) {
                        for (const [cid, mid] of msgIds) {
                            if (mid) api.channels.deleteMessage(cid, mid).catch(() => null);
                        }

                        const errorCode = err instanceof DiscordAPIError ? err.code : null;
                        if (errorCode === RESTJSONErrorCodes.MaximumNumberOfInvitesReached) {
                            console.log(styleText("dim", `Error creating invite for reinvite experiment: ${err}`));
                            await interactionReply({
                                content: `O servidor atingiu o limite de convites para <#${inviteChannelId}>. Apaga alguns convites existentes e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                allowed_mentions: {},
                                flags: MessageFlags.Ephemeral,
                            });
                        } else if (errorCode === RESTJSONErrorCodes.MissingAccess || errorCode === RESTJSONErrorCodes.MissingPermissions) {
                            console.log(styleText("dim", `Error creating invite for reinvite experiment: ${err}`));
                            await interactionReply({
                                content: `Não tenho permissão para criar convites no canal armadilha <#${inviteChannelId}>. Concede-me a permissão Criar convite e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                allowed_mentions: {},
                                flags: MessageFlags.Ephemeral,
                            });
                        } else {
                            console.log(`Error fetching invite for reinvite experiment: ${err}`);
                            await interactionReply({
                                content: `Ocorreu um problema ao obter o convite para a opção "Convite de regresso". Confirma as minhas permissões e tenta novamente.\n-# Não foram efetuadas alterações.`,
                                allowed_mentions: {},
                                flags: MessageFlags.Ephemeral,
                            });
                        }
                        return;
                    }
                    const messages = await db.getHoneypotMessages(guildId);
                    if (messages.dm_message && !messages.dm_message?.includes(defaultHoneypotUserDMMessageReinvitePart)) {
                        const newDmMessage = messages.dm_message + defaultHoneypotUserDMMessageReinvitePart;
                        await db.setHoneypotMessages(guildId, {
                            ...messages,
                            dm_message: newDmMessage,
                        });
                    }
                } else if (!newConfig.experiments.includes("reinvite") && prevConfig?.experiments.includes("reinvite")) {
                    await db.setReinvite(guildId, false);
                    const messages = await db.getHoneypotMessages(guildId);
                    if (messages.dm_message?.includes(defaultHoneypotUserDMMessageReinvitePart)) {
                        const newDmMessage = messages.dm_message.replace(defaultHoneypotUserDMMessageReinvitePart, "");
                        await db.setHoneypotMessages(guildId, {
                            ...messages,
                            dm_message: newDmMessage,
                        });
                    }
                }

                await db.setConfig({
                    guild_id: guildId,
                    log_channel_id: newConfig.log_channel_id,
                    action: newConfig.action,
                    experiments: newConfig.experiments,
                });
                await db.setHoneypotChannels(guildId, selectedChannelIds.map(id => ({
                    channel_id: id,
                    msg_id: msgIds.get(id) ?? null,
                })));
                if (inviteCode) await db.setReinvite(guildId, inviteCode);
                for (const id of selectedChannelIds) errorfulChannels.delete(id);
                if (gateway) {
                    void gateway.setSubscribedMessageChannelCache(guildId, selectedChannelIds.length > 0 ? selectedChannelIds : null)
                        .catch((err) => console.error("WATCHED filter update failed:", err));
                    // normal channel subscribed is lower
                }

                try {
                    await interactionReply({
                        content: `Configuração do Vulto Guard atualizada.\n`
                            + `-# - Canais armadilha: ${selectedChannelIds.map(c => `<#${c}>`).join(", ")}\n`
                            + `-# - Canal de registos: <#${newConfig.log_channel_id}>\n`
                            + `-# - Ação: **${newConfig.action === "softban" ? "softban" : newConfig.action === "ban" ? "banimento permanente" : "desativada"}**\n`
                            + (newConfig.experiments.length > 0 ?
                                `-# - Opções: ${newConfig.experiments.map(e => `\`${e}\``).join(", ")}` : ''),
                        allowed_mentions: {},
                    });
                } catch (err) {
                    console.error(`Error sending interaction reply for honeypot config update: ${err}`);
                    // this can error if discord gives us an invalid token, but thats no excuse to finish what we started
                }


                // clean up old warning messages from channels that were removed
                for (const ch of removedChannels) {
                    if (ch.msg_id) {
                        api.channels.deleteMessage(ch.channel_id, ch.msg_id).catch(() => null);
                    }
                }

                // if running in channel named "honeypot" but isn't selected, make a ephemeral followup suggesting them to select it or remove duplicate
                if (interaction.channel && interaction.channel.name === "honeypot" && !selectedChannelIds.includes(interaction.channel.id)) {
                    api.interactions.followUp(interaction.application_id, interaction.token, {
                        content: `ℹ️ O canal atual chama-se “honeypot”, mas não está selecionado como canal armadilha. Podes selecioná-lo ou mudar/remover o canal duplicado.`,
                        flags: MessageFlags.Ephemeral,
                        allowed_mentions: {},
                    }).catch(() => null);
                }

                // ensure we have the webhooks for channel warmer experiment (and soon for log channel too)
                let webhooks = await db.getWebhooks(guildId);
                if (newConfig.experiments.includes("channel-warmer") /*|| newConfig.log_channel_id*/) {
                    const needWebhook = new Set<string>();
                    for (const id of [...selectedChannelIds, /*newConfig.log_channel_id*/]) {
                        if (!id || webhooks.find(w => w.channel_id === id || w.threads.includes(id))) continue;
                        const channel = interaction.data.resolved?.channels?.[id];
                        const parentId = channel && (channel.type === ChannelType.PublicThread || channel.type === ChannelType.PrivateThread) && channel.parent_id
                            ? channel.parent_id
                            : id;
                        if (parentId === id) {
                            needWebhook.add(id);
                            continue;
                        }
                        const existing = webhooks.find(w => w.channel_id === parentId);
                        if (existing) {
                            if (!existing.threads.includes(id)) {
                                existing.threads.push(id);
                                await db.setWebhookThreads(existing.webhook_id, existing.threads);
                            }
                        } else {
                            needWebhook.add(parentId);
                        }
                    }

                    let avatarStr = null as string | null;
                    for (const parentId of needWebhook) {
                        try {
                            let threads = Object.entries(interaction.data.resolved?.channels ?? {})
                                .filter(([cid, ch]) => (ch.type === ChannelType.PublicThread || ch.type === ChannelType.PrivateThread) && ch.parent_id === parentId)
                                .map(([cid]) => cid);
                            threads = [...new Set(threads)]
                            const existingWebhooks = await api.channels.getWebhooks(parentId);
                            const existingWebhook = existingWebhooks.find(w => w.application_id === interaction.application_id && w.token);
                            if (existingWebhook) {
                                await db.setWebhook(guildId, parentId, existingWebhook.id, existingWebhook.token!, threads);
                                webhooks.push({ guild_id: guildId, channel_id: parentId, webhook_id: existingWebhook.id, token: existingWebhook.token!, threads });
                                continue;
                            }
                            if (!avatarStr) {
                                avatarStr = null;
                            }
                            const webhook = await api.channels.createWebhook(
                                parentId,
                                { name: "Vulto Guard", avatar: avatarStr },
                                { reason: "Webhook to send bot messages in the channel (channel warmer or log messages)" },
                            );
                            if (!webhook.token) throw new Error("Webhook created but no token returned");

                            await db.setWebhook(guildId, parentId, webhook.id, webhook.token, threads);
                            webhooks.push({ guild_id: guildId, channel_id: parentId, webhook_id: webhook.id, token: webhook.token, threads });
                        } catch (err) {
                            console.log(`Failed to create channel webhook in InteractionCreate: ${err}`);
                        }
                    }
                }

                if (gateway) {
                    const watchedChannels = await db.getWatchedChannelIds(guildId);
                    void gateway.setSubscribedChannelCache(guildId, watchedChannels.length > 0 ? watchedChannels : null)
                        .catch((err) => console.error("WATCHED filter update failed:", err));
                }

                // run experiments that were just enabled immediately
                if (!prevConfig?.experiments.includes("channel-warmer") && newConfig.experiments.includes("channel-warmer")) {
                    for (const id of selectedChannelIds) {
                        try {
                            const webhook = webhooks.find(w => w.channel_id === id || w.threads.includes(id));
                            await channelWarmerExperiment(api, guildId, id, webhook)
                        } catch (err) {
                            api.channels.createMessage(newConfig.log_channel_id || id, {
                                content: `Ocorreu um problema ao enviar uma mensagem para <#${id}> com a opção "Manter canal ativo". Confirma as minhas permissões.`,
                                allowed_mentions: {},
                                nonce: Bun.hash(`${id}:channel-warmer-test`).toString(16),
                                enforce_nonce: true,
                            }).catch(() => null);
                        }
                    }
                }
                if (
                    (!prevConfig?.experiments.includes("random-channel-name") && newConfig.experiments.includes("random-channel-name"))
                    || (!prevConfig?.experiments.includes("random-channel-name-chaos") && newConfig.experiments.includes("random-channel-name-chaos"))
                ) {
                    for (const id of selectedChannelIds) {
                        try {
                            await randomChannelNameExperiment(api, guildId, id, newConfig.experiments.includes("random-channel-name-chaos"))
                        } catch (err) {
                            api.channels.createMessage(newConfig.log_channel_id || id, {
                                content: `Ocorreu um problema ao atualizar o canal <#${id}> com a opção "Nome aleatório do canal". Confirma as minhas permissões.`,
                                allowed_mentions: {},
                                nonce: Bun.hash(`${id}:random-channel-name-test`).toString(16),
                                enforce_nonce: true,
                            }).catch(() => null);
                        }
                    }
                }
                return;
            }

            function getDmMessage(config: HoneypotConfig | null, guild: Awaited<ReturnType<typeof getGuildInfo>> | null): string {
                let msg = defaultHoneypotUserDMMessage;
                if (config?.experiments?.includes("reinvite")) {
                    msg += defaultHoneypotUserDMMessageReinvitePart;
                }
                if (guild?.isDiscoverable) {
                    msg = msg.replace(" **{{server:name}}** ", " **{{server:name:linked}}** ");
                }
                return msg;
            }
            // slash command handler: show modal
            if (guildId && interaction.type === InteractionType.ApplicationCommand && interaction.data.name === "vulto-mensagens") {
                const [messages, config, guild] = await Promise.all([
                    db.getHoneypotMessages(guildId),
                    db.getConfig(guildId),
                    getGuildInfo(api, guildId, AbortSignal.timeout(500), redis).catch(() => null)
                ]);

                if (!config) {
                    const commands = await getCommandIdCache(redis)
                    return api.interactions.reply(interaction.id, interaction.token, {
                        content: `Configura primeiro o Vulto Guard. Executa ${commands?.["vulto-guard"] ? `</vulto-guard:${commands["vulto-guard"]}>` : "`/vulto-guard`"} para começar.`,
                        flags: MessageFlags.Ephemeral
                    });
                }

                const modal: APIModalInteractionResponseCallbackData = {
                    title: "Mensagens do Vulto Guard",
                    custom_id: `honeypot_messages_modal:${userContextHash}`,
                    components: [
                        {
                            type: ComponentType.TextDisplay,
                            content: "Personaliza as mensagens do Vulto Guard:\n" +
                                "-# - Podes usar as variáveis apresentadas no texto predefinido.\n" +
                                "-# - Deixa a caixa vazia para repor o texto predefinido.\n" +
                                "-# - Mantém as mensagens claras e informativas."
                        },
                        {
                            type: ComponentType.Label,
                            label: "Aviso do canal armadilha",
                            description: "Mensagem apresentada no canal armadilha",
                            component: {
                                type: ComponentType.TextInput,
                                custom_id: "honeypot_warning",
                                style: TextInputStyle.Paragraph,
                                min_length: Math.min(25, (messages?.warning_message?.trim()?.length || 25)),
                                max_length: 1500,
                                required: false,
                                value: messages?.warning_message?.slice(0, 1500) || defaultHoneypotWarningMessage,
                            },
                        },
                        {
                            type: ComponentType.Label,
                            label: "Mensagem privada",
                            description: "Mensagem enviada por privado a quem acionar a armadilha",
                            component: {
                                type: ComponentType.TextInput,
                                custom_id: "honeypot_dm_message",
                                style: TextInputStyle.Paragraph,
                                min_length: Math.min(25, (messages?.dm_message?.trim()?.length || 25)),
                                max_length: 1000,
                                required: false,
                                value: (messages?.dm_message || getDmMessage(config, guild))?.slice(0, 1000),
                            },
                        },
                        {
                            type: ComponentType.Label,
                            label: "Mensagem de registo",
                            description: "Mensagem apresentada no canal de registos",
                            component: {
                                type: ComponentType.TextInput,
                                custom_id: "log_message",
                                style: TextInputStyle.Paragraph,
                                min_length: Math.min(25, (messages?.log_message?.trim()?.length || 25)),
                                max_length: 500,
                                required: false,
                                value: messages?.log_message?.slice(0, 500) || defaultLogActionMessage,
                            },
                        },
                        {
                            type: ComponentType.Label,
                            label: "Repor todas as mensagens",
                            description: "Descarta as alterações e repõe todas as mensagens predefinidas.",
                            component: {
                                type: ComponentType.Checkbox,
                                custom_id: "reset_messages",
                                default: false
                            },
                        },
                    ]
                };
                await api.interactions.createModal(interaction.id, interaction.token, modal);
                return;
            }

            // modal submit handler: update config from modal values
            else if (guildId && interaction.type === InteractionType.ModalSubmit && interaction.data.custom_id === `honeypot_messages_modal:${userContextHash}`) {
                const [config, channels, guild] = await Promise.all([
                    db.getConfig(guildId),
                    db.getChannels(guildId),
                    getGuildInfo(api, guildId, AbortSignal.timeout(500), redis).catch(() => null)
                ]);

                const newMessages: Awaited<ReturnType<typeof db.getHoneypotMessages>> = {
                    dm_message: null,
                    warning_message: null,
                    log_message: null,
                }
                let reset = false;

                for (const label of interaction.data.components) {
                    if (label.type !== ComponentType.Label) continue;
                    const c = (label).component ?? label;
                    if (!c || reset) continue;

                    if (c.type === ComponentType.TextInput) {
                        if (c.custom_id === "honeypot_warning" && c.value.length) {
                            if (c.value !== defaultHoneypotWarningMessage) newMessages.warning_message = c.value;
                        }
                        if (c.custom_id === "honeypot_dm_message" && c.value.length) {
                            if (c.value !== defaultHoneypotUserDMMessage && c.value !== getDmMessage(config, guild)) newMessages.dm_message = c.value;
                        }
                        if (c.custom_id === "log_message" && c.value.length) {
                            if (c.value !== defaultLogActionMessage) newMessages.log_message = c.value;
                        };
                    }
                    if (c.type === ComponentType.Checkbox) {
                        if (c.custom_id === "reset_messages" && c.value) {
                            reset = true;
                            newMessages.dm_message = null;
                            newMessages.warning_message = null;
                            newMessages.log_message = null;
                        }
                    }
                }

                // test that the messages are "safe" with rudimentary checks for bad words
                const warningMsgSus = newMessages.warning_message ? containsBadWord(newMessages.warning_message) : false;
                const dmMsgSus = newMessages.dm_message ? containsBadWord(newMessages.dm_message) : false;
                const logMsgSus = newMessages.log_message ? containsBadWord(newMessages.log_message) : false;
                if (warningMsgSus || dmMsgSus || logMsgSus) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: `Uma ou mais mensagens contêm termos não permitidos no Discord. Remove linguagem inadequada e tenta novamente.\n-# Não foram guardadas alterações.`,
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                // honeypot log should contain {{user:mention}}, so its not fully a free for all
                const logMsgMustIncludeOneOf = ["{{user:mention}}", "{{user:ping}}", "{{user:id}}"];
                if (newMessages.log_message && !logMsgMustIncludeOneOf.some(variable => newMessages.log_message!.includes(variable))) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: `A mensagem de registo tem de incluir \`{{user:mention}}\` para identificar quem acionou a armadilha. Inclui essa variável e tenta novamente.\n-# Não foram guardadas alterações.`,
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                await api.interactions.reply(interaction.id, interaction.token, {
                    flags: MessageFlags.IsComponentsV2,
                    components: [
                        {
                            type: ComponentType.TextDisplay,
                            content: "**Mensagens do Vulto Guard atualizadas.**",
                        },
                        {
                            type: ComponentType.Section,
                            components: [{
                                type: ComponentType.TextDisplay,
                                content: newMessages.warning_message ? "Aviso do canal armadilha" : "Aviso do canal armadilha\n-# *(A usar o texto predefinido)*",
                            }],
                            accessory: {
                                type: ComponentType.Button,
                                style: ButtonStyle.Secondary,
                                label: "Pré-visualizar aviso",
                                custom_id: newMessages.warning_message ? "preview_message:warning:#1" : "preview_message:warning",
                            }
                        },
                        newMessages.warning_message && {
                            type: ComponentType.Container,
                            components: [{
                                type: ComponentType.TextDisplay,
                                content: newMessages.warning_message,
                                id: 1
                            }],
                        },
                        {
                            type: ComponentType.Section,
                            components: [{
                                type: ComponentType.TextDisplay,
                                content: newMessages.dm_message ? "Mensagem privada" : "Mensagem privada\n-# *(A usar o texto predefinido)*",
                            }],
                            accessory: {
                                type: ComponentType.Button,
                                style: ButtonStyle.Secondary,
                                label: "Pré-visualizar mensagem privada",
                                custom_id: newMessages.dm_message ? "preview_message:dm:#2" : "preview_message:dm",
                            }
                        },
                        newMessages.dm_message && {
                            type: ComponentType.Container,
                            components: [{
                                type: ComponentType.TextDisplay,
                                content: newMessages.dm_message,
                                id: 2
                            }],
                        },
                        {
                            type: ComponentType.Section,
                            components: [{
                                type: ComponentType.TextDisplay,
                                content: newMessages.log_message ? "Mensagem de registo" : "Mensagem de registo\n-# *(A usar o texto predefinido)*",
                            }],
                            accessory: {
                                type: ComponentType.Button,
                                style: ButtonStyle.Secondary,
                                label: "Pré-visualizar registo",
                                custom_id: newMessages.log_message ? "preview_message:log:#3" : "preview_message:log",
                            }
                        },
                        newMessages.log_message && {
                            type: ComponentType.Container,
                            components: [{
                                type: ComponentType.TextDisplay,
                                content: newMessages.log_message,
                                id: 3
                            }],
                        },
                    ].filter(e => !!e),

                    allowed_mentions: {},
                } as RESTPostAPIChannelMessageJSONBody);

                await db.setHoneypotMessages(guildId, newMessages);

                if (!config?.experiments.includes("no-warning-msg")) {
                    const msgIds = new Map<string, string | null>();
                    await Promise.allSettled(channels.map(async (msgChannel) => {
                        const guildModeratedCount = await db.getModeratedCount(guildId, channels.length > 1 ? msgChannel.channel_id : null);
                        const messageBody = honeypotWarningMessage(guildModeratedCount, config?.action || 'softban', newMessages.warning_message);

                        try {
                            if (!msgChannel.msg_id) {
                                const msg = await api.channels.createMessage(msgChannel.channel_id, messageBody);
                                msgIds.set(msgChannel.channel_id, msg.id);
                            } else {
                                try {
                                    await api.channels.editMessage(msgChannel.channel_id, msgChannel.msg_id, messageBody);
                                } catch {
                                    const msg = await api.channels.createMessage(msgChannel.channel_id, messageBody);
                                    msgIds.set(msgChannel.channel_id, msg.id);
                                }
                            }
                        } catch (err) {
                            if (err instanceof DiscordAPIError && (err.code == RESTJSONErrorCodes.MissingAccess || err.code == RESTJSONErrorCodes.MissingPermissions)) {
                                console.log(styleText('dim', `Error updating honeypot warning message (interaction handler): ${err}`));
                                await api.interactions.followUp(interaction.id, interaction.token, {
                                    content: `Não tenho acesso ao canal armadilha <#${msgChannel.channel_id}> para atualizar o aviso. Confirma que tenho as permissões Ver canal e Enviar mensagens.\n-# As mensagens personalizadas foram guardadas.`,
                                    allowed_mentions: {},
                                    flags: MessageFlags.Ephemeral,
                                });
                            } else {
                                console.log(`Error updating honeypot warning message (interaction handler): ${err}`);
                                await api.interactions.followUp(interaction.id, interaction.token, {
                                    content: `Ocorreu um problema ao atualizar o aviso no canal armadilha <#${msgChannel.channel_id}>. Confirma as minhas permissões e o texto personalizado.\n-# As mensagens personalizadas foram guardadas.`,
                                    allowed_mentions: {},
                                    flags: MessageFlags.Ephemeral,
                                });
                            }
                            return;
                        }
                    }));
                    if (msgIds.size > 0) {
                        await db.setHoneypotChannels(guildId, channels.map(c => ({
                            channel_id: c.channel_id,
                            msg_id: msgIds.get(c.channel_id) ?? c.msg_id,
                        })));
                    }
                }
                return;
            }

            // dm command to show stats or button to show guild stats
            else if (
                (interaction.type === InteractionType.MessageComponent && interaction.data.custom_id === "moderated_count_button") ||
                (interaction.type === InteractionType.ApplicationCommand && interaction.data.name === "stats")
            ) {
                let serverStatMsg = null as string | null;
                let userStatMsg = null as string | null;
                const { totalGuilds, totalModerated } = await db.getStats()

                if (guildId) {
                    const [guildStats, channels, recentModerations] = await Promise.all([
                        db.getGuildStats(guildId),
                        db.getChannels(guildId),
                        db.getRecentGuildModerationCount(guildId, 7),
                    ]);

                    const channelLessStats = guildStats.find(s => s.channel_id === null)?.moderatedCount;
                    const totalInGuild = guildStats.reduce((acc, stat) => acc + stat.moderatedCount, 0);

                    serverStatMsg = `Total de ações de moderação neste servidor: \`${totalInGuild.toLocaleString()}\``;
                    for (const channel of channels) {
                        const stat = guildStats.find(s => s.channel_id === channel.channel_id);
                        serverStatMsg += `\n-# - <#${channel.channel_id}>: \`${stat ? stat.moderatedCount.toLocaleString() : 0}\``;
                    }
                    if (channelLessStats && channelLessStats > 0) {
                        serverStatMsg += `\n-# - *Canais armadilha removidos*: \`${channelLessStats.toLocaleString()}\``;
                    }
                    if (recentModerations > 0) {
                        serverStatMsg += `\nAções nos últimos 7 dias: \`${recentModerations.toLocaleString()}\``;
                    }
                } else {
                    const userId = (interaction.user || interaction.member?.user)?.id
                    const userModeratedCount = userId ? await db.getUserModeratedCount(userId) : 0;
                    userStatMsg = `Número de vezes que acionaste a armadilha: \`${userModeratedCount.toLocaleString()}\``
                }

                const globalStatsMsg =
                    `Total de servidores: \`${totalGuilds.toLocaleString()}\`\n` +
                    `Total de ações de moderação: \`${totalModerated.toLocaleString()}\``;

                const msg = statsMessage(globalStatsMsg, serverStatMsg, userStatMsg)
                await api.interactions.reply(interaction.id, interaction.token,
                    interaction.type === InteractionType.MessageComponent
                        ? { ...msg, flags: MessageFlags.Ephemeral | (msg.flags || 0) }
                        : msg
                );
            }

            // into welcome command to allow early deleting
            else if (guildId && interaction.type === InteractionType.MessageComponent && interaction.data.custom_id === "delete_intro_message") {
                if (!interaction.member?.permissions || !hasPermission(BigInt(interaction.member.permissions), PermissionFlagsBits.ManageMessages)) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: "Precisas da permissão Gerir mensagens para apagar esta mensagem.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                await api.channels.deleteMessage(interaction.message.channel_id, interaction.message.id).catch(() => null);
                await api.interactions.deferMessageUpdate(interaction.id, interaction.token).catch(() => null);
                if (redis) removeFromDeleteMessageCache(interaction.message.channel_id, interaction.message.id, redis).catch(() => null);
            }

            // easy unban button
            else if (guildId && interaction.type === InteractionType.MessageComponent && interaction.data.custom_id.startsWith("unban:")) {
                if (!interaction.member?.permissions || !hasPermission(BigInt(interaction.member.permissions), PermissionFlagsBits.BanMembers)) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: "Precisas da permissão Banir membros para remover o banimento deste utilizador.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }
                if (!interaction.app_permissions || !hasPermission(BigInt(interaction.app_permissions), PermissionFlagsBits.BanMembers)) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: "Preciso da permissão Banir membros para remover o banimento deste utilizador.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                const messageAge = Date.now() - new Date(interaction.message.timestamp).getTime();
                if (messageAge > 24 * 60 * 60 * 1000) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: "Este botão expirou porque passaram mais de 24 horas desde o banimento. Usa a secção de banimentos nas definições do servidor.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                const userIdToUnban = interaction.data.custom_id.slice("unban:".length);

                try {
                    await api.guilds.unbanUser(guildId, userIdToUnban, { reason: `Banimento removido por @${interaction.member.user.username} através do registo do Vulto Guard` });
                } catch (err) {
                    if (err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownBan) {
                        await api.interactions.reply(interaction.id, interaction.token, {
                            content: "Este utilizador não está atualmente banido.",
                            allowed_mentions: {},
                            flags: MessageFlags.Ephemeral,
                        });
                        return;
                    }

                    console.log(`Error unbanning user: ${err}`);
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: "Ocorreu um problema ao remover o banimento. Confirma as minhas permissões e tenta novamente.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                await api.interactions.reply(interaction.id, interaction.token, {
                    content: `O banimento de <@${userIdToUnban}> foi removido por <@${interaction.member.user.id}>.`,
                    allowed_mentions: {},
                });
            }

            // simple way to give more useful info on possible cause for ban fail
            else if (guildId && interaction.type === InteractionType.MessageComponent && interaction.data.custom_id.startsWith("troubleshoot_ban:")) {
                if (!interaction.member?.permissions || !hasPermission(BigInt(interaction.member.permissions), PermissionFlagsBits.BanMembers)) {
                    await api.interactions.reply(interaction.id, interaction.token, {
                        content: "Precisas da permissão Banir membros para consultar o diagnóstico.",
                        allowed_mentions: {},
                        flags: MessageFlags.Ephemeral,
                    });
                    return;
                }

                const userIdToCheck = interaction.data.custom_id.slice("troubleshoot_ban:".length);
                const [roles, member, botMember] = await Promise.all([
                    api.guilds.getRoles(guildId).catch(() => null),
                    api.guilds.getMember(guildId, userIdToCheck).catch(() => null),
                    api.guilds.getMember(guildId, interaction.application_id).catch(() => null),
                ]);

                const userRoles = member?.roles ?? [];
                const botRoles = botMember?.roles ?? [];
                const roleInfo = roles?.sort((a, b) => b.position - a.position).map(r => ({
                    id: r.id,
                    isUser: userRoles.includes(r.id) || r.id === guildId,
                    isBot: botRoles.includes(r.id) || r.id === guildId,
                })) ?? [];

                const botPermissions = botRoles.reduce((acc, role) => acc | BigInt(roles?.find(r => r.id === role)?.permissions ?? "0"), 0n);
                const userPermissions = userRoles.reduce((acc, role) => acc | BigInt(roles?.find(r => r.id === role)?.permissions ?? "0"), 0n);

                await api.interactions.reply(interaction.id, interaction.token, {
                    flags: MessageFlags.Ephemeral,
                    allowed_mentions: {},
                    content: trim(`## Diagnóstico das permissões de banimento
A verificar se <@${interaction.application_id}> tem permissões para banir <@${userIdToCheck}> neste servidor.

**Permissões:**
-# - O bot tem Banir membros: **${hasPermission(botPermissions, PermissionFlagsBits.BanMembers) ? "Sim" : "Não"}**
-# - O utilizador não é administrador: **${!(hasPermission(userPermissions, PermissionFlagsBits.Administrator)) ? "Sim" : "Não"}**

**Cargos:** (por ordem, do mais alto para o mais baixo)
${roleInfo.map(r => `-# - <@&${r.id}> ${r.isUser ? " **[utilizador]**" : ""}${r.isBot ? " **[bot]**" : ""}`).join("\n") || "-# *(nenhum)*"}

`, 2000),
                });
            }


            // a way to see if the templates work for custom messages, without having to trigger the honeypot
            else if (guildId && interaction.type === InteractionType.MessageComponent && interaction.data.custom_id.startsWith("preview_message:")) {
                const [type, id] = interaction.data.custom_id.split(":").slice(1);
                let messageContent: string | null = null;
                if (id?.startsWith("#")) {
                    const targetId = parseInt(id.slice(1));
                    if (!isNaN(targetId)) {
                        const found = interaction.message?.components
                            ?.filter((c): c is APIContainerComponent => c.type === ComponentType.Container)
                            ?.flatMap(c => c.components)
                            ?.find((c): c is APITextDisplayComponent => c.type === ComponentType.TextDisplay && c.id === targetId);
                        messageContent = found?.content ?? null;
                    }
                }

                const [config, channels] = await Promise.all([
                    db.getConfig(guildId),
                    db.getChannels(guildId),
                ]);

                const replyEphemeral = (msg: RESTPostAPIChannelMessageJSONBody) =>
                    api.interactions.reply(interaction.id, interaction.token, {
                        ...msg,
                        flags: (msg.flags ?? 0) | MessageFlags.Ephemeral,
                    });

                if (type === "warning") {
                    await replyEphemeral(honeypotWarningMessage(0, config?.action || "softban", messageContent));
                } else if (type === "dm") {
                    const server = await getGuildInfo(api, guildId, AbortSignal.timeout(1000), redis).catch(() => null);
                    const reinviteCode = config?.experiments?.includes("reinvite") && await db.getReinvite(guildId);
                    const channelLink = channels?.[0] ? `https://discord.com/channels/${guildId}/${channels[0].channel_id}/${channels[0].msg_id ?? ""}` : `https://discord.com/channels/${guildId}`;
                    const user = interaction.member?.user || interaction.user;
                    await replyEphemeral(honeypotUserDMMessage(
                        user?.id || "0",
                        config?.action || "softban",
                        server?.name ?? guildId,
                        server?.isDiscoverable ? `https://discord.com/servers/${guildId}` : undefined,
                        channelLink,
                        reinviteCode ? `https://discord.gg/${reinviteCode}` : null,
                        false,
                        messageContent
                    ));
                } else if (type === "log") {
                    const user = interaction.member?.user || interaction.user;
                    const channelId = channels?.[0]?.channel_id || "0";
                    await replyEphemeral(logActionMessage(user || { id: "0" }, interaction.member || null, channelId, config?.action || "softban", messageContent, 0));
                } else {
                    await replyEphemeral({
                        content: "Tipo de mensagem desconhecido para pré-visualização.",
                        allowed_mentions: {},
                    });
                }

                return;
            }
        } catch (err) {
            let interactionInfo = "";
            if (interaction.type === InteractionType.ApplicationCommand) {
                interactionInfo = `/${interaction.data.name}`;
            } else if (interaction.type === InteractionType.MessageComponent) {
                interactionInfo = `msg ${interaction.data.custom_id.split(":")[0]}`;
            } else if (interaction.type === InteractionType.ModalSubmit) {
                interactionInfo = `modal ${interaction.data.custom_id.split(":")[0]}`;
            }
            console.error(`Error with InteractionCreate handler [${interactionInfo}]: ${err}`);
        }
    }
};

function validateConfigPermissions(
    config: Pick<HoneypotConfig, "log_channel_id" | "action" | "experiments">,
    channels: string[],
    channelResolvable: Record<string, APIInteractionDataResolvedChannel> | undefined,
    memberPermissions: string | undefined,
    appPermissions: string | undefined,
): string[] {
    const errors: string[] = [];
    const ch = (id: string) => channelResolvable?.[id];
    const need = (ok: boolean, msg: string) => { if (!ok) errors.push(msg); };
    const issue = (msg: string) => errors.push(msg);

    const channelPerms = PermissionFlagsBits.SendMessages | PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ManageChannels;
    need(!!config.log_channel_id, "Seleciona um canal privado da equipa para os registos de moderação.");
    for (const id of channels) {
        const userPerms = BigInt(ch(id)?.permissions || "0");
        const appPerms = BigInt(ch(id)?.app_permissions || "0");

        need(hasPermission(userPerms, channelPerms),
            `Não tens permissões suficientes para definir <#${id}> como canal armadilha. São necessárias as permissões Enviar mensagens, Ver canal, Gerir mensagens e Gerir canais.`);
        need(hasPermission(appPerms, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages),
            `Não tenho permissões suficientes no canal armadilha <#${id}>. Preciso das permissões Ver canal e Enviar mensagens.`);

        if (config.experiments.includes("random-channel-name") || config.experiments.includes("random-channel-name-chaos")) {
            need(hasPermission(appPerms, PermissionFlagsBits.ManageChannels),
                `Preciso da permissão Gerir canais em <#${id}> para ativar a opção “Nome aleatório do canal”.`);
        }
        if (config.experiments.includes("recreate-channel")) {
            need(hasPermission(appPerms, PermissionFlagsBits.ManageChannels),
                `Preciso da permissão Gerir canais em <#${id}> (e no servidor) para ativar a opção “Recriar canal”.`);
        }
        if (config.experiments.includes("channel-warmer")) {
            need(hasPermission(userPerms, PermissionFlagsBits.ManageWebhooks),
                `Precisas da permissão Gerir webhooks em <#${id}> para ativar “Manter canal ativo”.`);
            need(hasPermission(appPerms, PermissionFlagsBits.ManageWebhooks),
                `Preciso da permissão Gerir webhooks em <#${id}> para ativar “Manter canal ativo”.`);
        }
        if (config.experiments.includes("forward-message")) {
            need(hasPermission(appPerms, PermissionFlagsBits.ReadMessageHistory),
                `Preciso da permissão Ler histórico de mensagens em <#${id}> para reencaminhar mensagens.`);
        }
        if (config.experiments.includes("ensure-msg-delete")) {
            need(hasPermission(appPerms, PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ReadMessageHistory),
                `Preciso das permissões Gerir mensagens e Ler histórico de mensagens em <#${id}> (e noutros canais) para garantir a eliminação de mensagens.`);
        }
    }

    if (config.log_channel_id) {
        const logCh = ch(config.log_channel_id);
        const logPerms = PermissionFlagsBits.SendMessages | PermissionFlagsBits.ViewChannel // | PermissionFlagsBits.ManageWebhooks;

        need(hasPermission(BigInt(logCh?.permissions || "0"), logPerms),
            `Não tens permissões suficientes para definir <#${config.log_channel_id}> como canal de registos. São necessárias as permissões Enviar mensagens e Ver canal.`);
        need(hasPermission(BigInt(logCh?.app_permissions || "0"), logPerms),
            `Não tenho permissões suficientes no canal de registos <#${config.log_channel_id}>. Preciso das permissões Enviar mensagens e Ver canal.`);

        // @ts-expect-error - nsfw prop does exist, not sure why not documented
        if (config.experiments.includes("forward-message") && logCh && !logCh.nsfw) {
            // @ts-expect-error - nsfw prop does exist, not sure why not documented
            const nsfwChannels = channels.filter(id => ch(id)?.nsfw === true);
            if (nsfwChannels.length > 0) {
                issue(`<#${config.log_channel_id}> não está marcado como NSFW, mas estes canais armadilha estão: ${nsfwChannels.map(id => `<#${id}>`).join(", ")}. Não é possível reencaminhar mensagens de canais NSFW para um canal que não seja NSFW.`);
            }
            need(hasPermission(BigInt(logCh?.app_permissions || "0"), PermissionFlagsBits.AttachFiles),
                `Preciso da permissão Anexar ficheiros em <#${config.log_channel_id}> para reencaminhar mensagens.`);
        }
    }

    const banActions = ["ban", "softban"];
    if (banActions.includes(config.action)) {
        need(!memberPermissions || hasPermission(BigInt(memberPermissions), PermissionFlagsBits.BanMembers),
            `Precisas da permissão Banir membros para selecionar esta ação de moderação.`);
        need(hasPermission(BigInt(appPermissions ?? "0"), PermissionFlagsBits.BanMembers),
            `Preciso da permissão Banir membros para executar esta ação de moderação.`);
    }

    if (config.experiments.includes("reinvite") && channels[0]!) {
        const inviteCh = ch(channels[0]);
        need(!inviteCh || hasPermission(BigInt(inviteCh.permissions), PermissionFlagsBits.CreateInstantInvite),
            `Precisas da permissão Criar convite em <#${inviteCh?.id}> para ativar “Convite de regresso”.`);
        need(!inviteCh || hasPermission(BigInt(inviteCh.app_permissions || "0"), PermissionFlagsBits.CreateInstantInvite),
            `Preciso da permissão Criar convite em <#${inviteCh?.id}> para ativar “Convite de regresso”.`);
    }

    if (config.experiments.includes("timeout-first")) {
        need(!memberPermissions || hasPermission(BigInt(memberPermissions), PermissionFlagsBits.ModerateMembers),
            `Precisas da permissão Moderar membros para ativar “Aplicar também timeout”.`);
        need(hasPermission(BigInt(appPermissions ?? "0"), PermissionFlagsBits.ModerateMembers),
            `Preciso da permissão Moderar membros para ativar “Aplicar também timeout”.`);
    }

    if (config.experiments.includes("no-dm") && config.experiments.includes("reinvite")) {
        issue(`“Convite de regresso” requer que “Mensagem privada” esteja ativada.`);
    }
    if (config.experiments.includes("forward-message") && config.experiments.includes("ensure-msg-delete")) {
        issue(`“Reencaminhar mensagem” e “Garantir eliminação de mensagens” são opções incompatíveis.`);
    }
    if (config.experiments.includes("forward-message") && !config.log_channel_id) {
        issue(`“Forward Message” option requires a log channel to be set.`);
    }

    return errors;
}

export default handler;
