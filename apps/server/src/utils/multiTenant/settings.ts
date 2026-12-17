import conf from "@/utils/conf";
import { currentIdentity } from "./context";
import { readUserSettings } from "./index";

const userFields = ["ui", "general", "privacy", "stores", "helloCompleted", "agentSystemPrompt", "agentNodeTools"];

export function userSettings(settings: Record<string, unknown>) {
  return Object.fromEntries(userFields.filter(key => Object.hasOwn(settings, key)).map(key => [key, settings[key]]));
}

export async function readCreationSettings() {
  const actor = currentIdentity();
  return actor?.role === "user" ? (await readUserSettings(actor.id)).settings : conf.get("settings", {});
}
