import { pathToFileURL } from "node:url";

export function requireUpstreamRelease() {
	if (process.env.GITHUB_REPOSITORY !== "earendil-works/pi") {
		console.error("Upstream releases are disabled. Use npm run pack:electivus for a local Electivus Pi build.");
		process.exit(1);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) requireUpstreamRelease();
