/// <reference types="astro/client" />
/// <reference path="../worker-configuration.d.ts" />

declare namespace Cloudflare {
  interface Env {
    DEEPSEEK_API_KEY?: string;
    GITHUB_TOKEN?: string;
  }
}
