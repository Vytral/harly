import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

/**
 * The conversation on the application page. Writing stays possible after the
 * news too, for 30 days, so nothing here ever tells.
 */
async function conversation(world: World) {
  const { listPortalMessagesAction } = await import("@/features/portal/message-actions");
  return listPortalMessagesAction({ applicationId: world.ids.application });
}

export const portalMessageSurfaces: Surface[] = [
  defineSurface({
    name: "portal messages",
    covers: { actions: ["portal/message-actions#listPortalMessagesAction"] },
    reveals: "never",
    observe: conversation,
  }),
  defineSurface({
    name: "read and send a portal message",
    covers: {
      actions: [
        "portal/message-actions#markPortalMessagesReadAction",
        "portal/message-actions#sendPortalMessageAction",
      ],
    },
    reveals: "never",
    acts: true,
    observe: async (world) => {
      const actions = await import("@/features/portal/message-actions");
      const applicationId = world.ids.application;
      const read = await actions.markPortalMessagesReadAction({ applicationId });
      const sent = await actions.sendPortalMessageAction({
        applicationId,
        body: "Is there any news?",
        clientId: "0b0c7b9e-3f1a-4f43-9d55-000000000001",
      });
      return { read, sent, after: await conversation(world) };
    },
  }),
];
