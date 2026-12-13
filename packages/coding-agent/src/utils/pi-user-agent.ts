import { formatUserAgent } from "@earendil-works/pi-ai";
import { APP_NAME, FORK } from "../config.ts";

/** pi's `User-Agent` for its own network requests; the same detailed form pi-ai sends to providers. */
export function getPiUserAgent(version: string): string {
	// The catalog service uses the leading pi version to negotiate compatible schemas.
	const agent = formatUserAgent({ userAgent: "detailed", version: FORK?.upstreamVersion ?? version });
	return FORK ? `${agent} ${APP_NAME}/${version}` : agent;
}
