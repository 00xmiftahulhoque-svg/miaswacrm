import { defineCloudflareConfig } from "@opennextjs/cloudflare";

export default defineCloudflareConfig({
  // R2 is not enabled on this Cloudflare account; omit r2IncrementalCache.
});

