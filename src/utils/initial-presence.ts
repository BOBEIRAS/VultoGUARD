import { ActivityType, PresenceUpdateStatus, type GatewayPresenceUpdateData } from "discord-api-types/v10";

const initialPresence = {
    since: null,
    activities: [{
        name: "Vulto Guard",
        state: "A proteger o servidor Vulto",
        type: ActivityType.Custom,
    }],
    status: PresenceUpdateStatus.Online,
    afk: false,
} satisfies GatewayPresenceUpdateData;

export default initialPresence;
