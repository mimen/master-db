import type { BBMessage } from "./bb-types";
import type { BlueBubbles, Result } from "./bluebubbles";

/** Creates a BlueBubbles FaceTime session link, then sends it through the same seam. */
export async function createAndSendFaceTimeLink(
  bb: BlueBubbles,
  chatGuid: string,
): Promise<Result<BBMessage>> {
  let link: Result<string>;
  try {
    link = await bb.createFaceTimeLink();
  } catch (error) {
    // The link goes out only in the text below, so however making it ended, nothing was sent and trying again is safe.
    return { ok: false, error: `FaceTime link was not created: ${String(error)}` };
  }
  if (!link.ok) return link;
  return bb.sendText(chatGuid, link.value);
}
