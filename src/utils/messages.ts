import { type RESTPostAPIChannelMessageJSONBody, MessageFlags, ComponentType, ButtonStyle, type APIUser, type APIComponentInContainer, type PartialAPIMessageInteractionGuildMember } from "discord-api-types/v10";
import type { HoneypotConfig } from "./db";
import { getDiscordDate, getDiscordDateMention } from "./tools";
const VULTO_RED = 0xE11D48;

export function honeypotWarningMessage(
  moderatedCount: number = 0,
  action: HoneypotConfig["action"] = 'softban',
  customText?: string | null
): RESTPostAPIChannelMessageJSONBody {
  const actionTextMap = {
    ban: { text: 'banimento permanente imediato', label: 'Banimentos' },
    softban: { text: 'softban imediato (banimento e remoção das mensagens recentes)', label: 'Softbans' },
    kick: { text: 'softban imediato (banimento e remoção das mensagens recentes)', label: 'Softbans' },
    disabled: { text: 'nenhuma ação (proteção desativada)', label: 'Deteções' }
  };
  const { text: actionText, label: labelText } = actionTextMap[action] || actionTextMap.ban!;
  const { text: messageText, imageUrls } = customText ? extractPossibleImages(customText) : { text: null, imageUrls: null };

  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: {},
    components: [
      {
        type: ComponentType.Container,
        accent_color: VULTO_RED,
        components: ([
          (messageText || !imageUrls) ? {
            type: ComponentType.TextDisplay,
            content: messageText?.replace(/\{\{action(:text)?\}\}/g, actionText)
              || `## ⚠️ CANAL ARMADILHA ANTI-SPAM\n\nNão envies mensagens aqui. Qualquer mensagem enviada neste canal resultará em **${actionText}**, por suspeita de conta comprometida ou bot de spam.`
          } as const : null,
          (imageUrls && imageUrls.length > 0) ? {
            type: ComponentType.MediaGallery,
            items: imageUrls.map(url => ({ media: { url } }))
          } as const : null,
          {
            type: ComponentType.ActionRow,
            components: [
              {
                type: ComponentType.Button,
                style: ButtonStyle.Secondary,
                label: `${labelText}: ${moderatedCount.toLocaleString()}`,
                custom_id: "moderated_count_button",
                // disabled: true,
                emoji: { name: "🛡️" }
              }
            ]
          }
        ] satisfies (APIComponentInContainer | null)[]).filter(e => !!e),
      },
    ]
  };
}

export const defaultHoneypotWarningMessage = "## ⚠️ CANAL ARMADILHA ANTI-SPAM\n\nNão envies mensagens aqui. Qualquer mensagem enviada neste canal resultará em **{{action:text}}**, por suspeita de conta comprometida ou bot de spam.";

const pastTenseActionText = {
  ban: 'banimento permanente',
  kick: 'softban',
  softban: 'softban',
  disabled: 'nenhuma ação (proteção desativada)'
} as const
export function honeypotUserDMMessage(userId: string, action: HoneypotConfig["action"], guildName: string, discoverableLink: string | undefined, link: string, reinviteUrl: string | null, isAdmin = false, customText?: string | null): RESTPostAPIChannelMessageJSONBody {
  const actionText = pastTenseActionText[action] || 'ação desconhecida';

  let containerComponents: APIComponentInContainer[] = []
  if (!customText) {
    containerComponents = [
      {
        type: ComponentType.TextDisplay,
        content: `## Vulto Guard — ação de moderação\nOlá <@${userId}>, foi aplicada a ação **${actionText}** à tua conta no servidor **${discoverableLink ? `[${guildName}](${discoverableLink})` : guildName}** por teres enviado uma mensagem no [canal armadilha](${link}).`
          + "\n\nSe não reconheces esta atividade, a tua conta poderá estar comprometida. Altera a palavra-passe, termina sessões desconhecidas e ativa a autenticação de dois fatores. Contacta a equipa de moderação deste servidor se precisares de ajuda."
      },
      ...(reinviteUrl ? [{
        type: ComponentType.TextDisplay,
        content: `Podes voltar a entrar através deste convite: ${reinviteUrl}`
      }] as const : []),
    ]
  } else {
    const { text: messageText, imageUrls } = extractPossibleImages(customText);
    if (messageText) containerComponents.push({
      type: ComponentType.TextDisplay,
      content: messageText
        .replace(/\{\{action(:text)?\}\}/g, actionText)
        .replace(/\{\{server:name:?\}\}/g, guildName)
        .replace(/\{\{server:name:linked\}\}/g, discoverableLink ? `[${guildName}](${discoverableLink})` : guildName)
        .replace(/\{\{honeypot:channel:link\}\}/g, link)
        .replace(/\{\{server:public-link\}\}/g, discoverableLink || guildName)
        .replace(/\{\{reinvite:link\}\}/g, reinviteUrl || "*<convite indisponível>*")
        .replace(/\{\{user:mention\}\}/g, `<@${userId}>`)
    })
    if (imageUrls && imageUrls.length > 0) containerComponents.push({
      type: ComponentType.MediaGallery,
      items: imageUrls.map(url => ({ media: { url } }))
    });
  };

  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: {},
    components: [
      {
        type: ComponentType.Container,
        accent_color: VULTO_RED,
        components: [
          ...containerComponents,
          {
            type: ComponentType.TextDisplay,
            content: `-# Mensagem automática ${customText ? "personalizada pela equipa de" : "enviada em nome de"} **${guildName}**. As respostas não são monitorizadas.`
          },
        ]
      },
      ...(isAdmin ? [{
        type: ComponentType.TextDisplay,
        content: `-# Esta é uma mensagem de exemplo: enquanto administrador, não podes ser alvo de ${actionText}.`
      }] as const : [])
    ]
  }
}

export const defaultHoneypotUserDMMessage = "## Vulto Guard — ação de moderação\n\nOlá {{user:mention}}, foi aplicada a ação **{{action:text}}** à tua conta no servidor **{{server:name}}** por teres enviado uma mensagem no [canal armadilha]({{honeypot:channel:link}})."
  + "\n\nSe não reconheces esta atividade, a tua conta poderá estar comprometida. Altera a palavra-passe, termina sessões desconhecidas e ativa a autenticação de dois fatores. Contacta a equipa de moderação deste servidor se precisares de ajuda.";
export const defaultHoneypotUserDMMessageReinvitePart = "\n\nPodes voltar a entrar através deste convite: {{reinvite:link}}";

export function logActionMessage(user: Partial<APIUser> & { id: string }, member: PartialAPIMessageInteractionGuildMember | null, honeypotChannelId: string, action: HoneypotConfig["action"], customText?: string | null, moderatedCount: number = 0, messageContent?: string): RESTPostAPIChannelMessageJSONBody {
  const actionText = pastTenseActionText[action] || 'ação desconhecida';
  const mention = `<@${user.id}>`;
  const channelMention = `<#${honeypotChannelId}>`;

  const replacements = {
    "user:id": user.id,
    "user": mention, "user:ping": mention, "user:mention": mention,
    "user:name": user?.username || user.id,
    "user:global-name": user?.global_name || user?.username || user.id,
    "user:created": () => getDiscordDateMention(getDiscordDate(user.id)),
    "message:content": messageContent?.replace(/```/g, "'''").slice(0, 900) || "(conteúdo indisponível; ativa o intent Message Content no portal do Discord)",
    "member:name": member?.nick || "*sem alcunha*",
    "member:nickname": member?.nick || "*sem alcunha*",
    "member:joined": member?.joined_at ? () => getDiscordDateMention(new Date(member.joined_at!)) : "*data desconhecida*",
    "member:roles": member?.roles?.length ? () => member.roles.map(id => `<@&${id}>`).join(", ") : "*sem cargos*",
    "action": actionText,
    "action:text": actionText,
    "honeypot:channel": channelMention,
    "honeypot:channel:mention": channelMention,
    "honeypot:channel:ping": channelMention,
    "honeypot:moderation-count": () => moderatedCount.toLocaleString(),
  } satisfies Record<string, string | (() => string)>;
  const str = (val: string | (() => string)) => typeof val === "function" ? val() : val;

  const text =
    customText?.replace(/\{\{([^}]+)\}\}/g, (_, key: keyof typeof replacements) => {
      const value = replacements[key];
      if (value == null) return `{{${key}}}`;
      return typeof value === "function" ? value() : value;
    }) ?? `${mention} foi alvo de ${actionText} por escrever no canal armadilha ${channelMention}.\n` +
    `-# ID do utilizador: \`${user.id}\` • Conta criada: ${replacements["user:created"]()} • Entrou no servidor: ${str(replacements["member:joined"])}\n` +
    `**Mensagem detetada:**\n\`\`\`\n${replacements["message:content"]}\n\`\`\``;
  const boundedText = text.slice(0, 1950);

  if (action !== 'ban') {
    // force disable all embeds
    if (boundedText.includes("<https://discord.com/users/")) {
      return {
        flags: MessageFlags.IsComponentsV2,
        allowed_mentions: {},
        components: [{
          type: ComponentType.TextDisplay,
          content: boundedText
        }]
      };
    }
    return {
      flags: MessageFlags.SuppressEmbeds,
      allowed_mentions: {},
      content: boundedText
    };
  }

  return {
    allowed_mentions: {},
    flags: MessageFlags.IsComponentsV2,
    components: [
      {
        type: ComponentType.Section,
        components: [{
          type: ComponentType.TextDisplay,
          content: boundedText
        }],
        accessory: {
          type: ComponentType.Button,
          style: ButtonStyle.Secondary,
          label: "Anular banimento",
          custom_id: `unban:${user.id}`,
        }
      }
    ]
  }
}

export const defaultLogActionMessage = "{{user:mention}} foi alvo de {{action:text}} por escrever no canal armadilha {{honeypot:channel:mention}}.\n-# ID do utilizador: `{{user:id}}` • Conta criada: {{user:created}} • Entrou no servidor: {{member:joined}}\n**Mensagem detetada:**\n```\n{{message:content}}\n```";


const imageUrlRegex = /^https:\/\/[^\s\/]+\.[a-zA-Z]{2,}\/[^\s?#]*\.(?:png|jpg|jpeg|gif|webp|avif|mp4|mov)(?:[?#][^\s]*)?$/i;
function extractPossibleImages(text: string): { text: string | null, imageUrls: string[] | null } {
  if (!text) return { text: null, imageUrls: null };
  const lines = text.split("\n");
  const imageUrls: string[] = [];
  let consumed = 0;
  for (const raw of lines.toReversed()) {
    const line = raw.trim();
    if (!line) { consumed++; continue; }
    if (!imageUrlRegex.test(line)) break;
    imageUrls.push(line);
    consumed++;
  }
  if (imageUrls.length > 0) {
    const newText = lines.slice(0, lines.length - consumed).join("\n").trim();
    return { text: newText || null, imageUrls: imageUrls.reverse() };
  }
  return { text, imageUrls: null };
}

export function statsMessage(globalStatsText: string, serverStatsText: string | null, userStatsText: string | null): RESTPostAPIChannelMessageJSONBody {
  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: {},
    components: [
      {
        type: ComponentType.Container,
        accent_color: VULTO_RED,
        components: [
          {
            type: ComponentType.TextDisplay,
            content: "## Vulto Guard — proteção anti-spam",
          },
          {
            type: ComponentType.TextDisplay,
            content: "Um **canal armadilha** ajuda a detetar atividade indesejada.",
          },
          {
            type: ComponentType.TextDisplay,
            content: "O Vulto Guard monitoriza um canal visível aos membros, mas que não deve ser usado para conversar. Bots de spam e contas comprometidas podem enviar mensagens nesse canal durante ataques ao servidor.",
          },
          {
            type: ComponentType.TextDisplay,
            content: "Quando alguém escreve no canal armadilha, o Vulto Guard pode aplicar automaticamente um softban ou banimento permanente, consoante a configuração da equipa.",
          },
        ],
      },
      {
        type: ComponentType.Container,
        accent_color: VULTO_RED,
        components: [
          {
            type: ComponentType.TextDisplay,
            content: "## Estatísticas do Vulto Guard",
          },
          {
            type: ComponentType.TextDisplay,
            content: serverStatsText ? `**Estatísticas do servidor:**\n${serverStatsText}`
              : userStatsText ? `**As tuas estatísticas:**\n${userStatsText}`
                : "*Não há estatísticas disponíveis.*",
          },
          {
            type: ComponentType.TextDisplay,
            content: "**Estatísticas globais:**\n" + globalStatsText,
          },
        ],
      },
    ]
  } as const
}
