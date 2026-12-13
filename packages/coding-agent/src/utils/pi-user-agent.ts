import { formatUserAgent } from "@earendil-works/pi-ai";
import { APP_NAME, FORK } from "../config.ts";

/** Identify the installed CLI on its own network requests. */
export function getPiUserAgent(version: string): string {
	return FORK ? `${APP_NAME}/${version}` : formatUserAgent({ userAgent: "detailed", version });
}
