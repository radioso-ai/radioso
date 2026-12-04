import path from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendRoot = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STANDALONE_MCP_URL = process.env.NODE_ENV === "production" ? "" : "http://localhost:8787/mcp";

// `allowsWasm` lets a page compile WebAssembly. The chat frame's voice client does, for its
// resampler worklet in browsers that cannot set the microphone's sample rate (Firefox); the
// dashboard does for pdf.js's JPEG 2000 decoder in a document's Original view. The consent and
// approval pages ask for neither.
const buildCspDirectives = ({ frameAncestors, allowsWasm = false }) => [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${allowsWasm ? " 'wasm-unsafe-eval'" : ""}${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http: https:",
  "font-src 'self' data:",
  "connect-src 'self' http: https: ws: wss:",
  "media-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  frameAncestors,
  "worker-src 'self' blob:",
].filter(Boolean).join("; ");

// The dashboard compiles WebAssembly too: pdf.js decodes JPEG 2000 pictures in the Original view with it.
const cspDirectives = buildCspDirectives({ frameAncestors: "frame-ancestors 'self'", allowsWasm: true });
const embedCspDirectives = buildCspDirectives({ frameAncestors: "", allowsWasm: true });

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: cspDirectives,
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    // Pages on this origin may ask for the microphone, and the browser still asks the person: Test
    // Chat's Talk does, and so does the chat frame on a customer's page, whose host delegates it with
    // the iframe's `allow="microphone"` (the launcher sets it only when the agent takes voice calls).
    // `self` reaches no frame of another origin. The policy is fixed when a document loads, and the
    // dashboard is entered through `/` and moved to `/w/...` on the client, so it is set on every page.
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=()",
  },
];

const embedSecurityHeaders = securityHeaders.map((header) =>
  header.key === "Content-Security-Policy" ? { ...header, value: embedCspDirectives } : header);

const resolvePublicMcpUrl = () => {
  if (process.env.NEXT_PUBLIC_MCP_URL) {
    return process.env.NEXT_PUBLIC_MCP_URL;
  }
  return DEFAULT_STANDALONE_MCP_URL;
};

const edition = process.env.NEXT_PUBLIC_RADIOSO_EDITION ?? process.env.RADIOSO_EDITION ?? "oss";
const agentCreationContributionsModule = path.join(frontendRoot, "lib/agent-creation-contributions-oss.ts");

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: frontendRoot,
  transpilePackages: ['@radioso/ui'],
  env: {
    NEXT_PUBLIC_RADIOSO_EDITION: edition,
    NEXT_PUBLIC_DOCS_URL:
      process.env.NEXT_PUBLIC_DOCS_URL ??
      process.env.DOCS_SITE_URL ??
      "https://docs.radioso.ai",
    NEXT_PUBLIC_MCP_URL: resolvePublicMcpUrl(),
  },
  experimental: {
    externalDir: true,
  },
  allowedDevOrigins: ["127.0.0.1"],
  images: {
    unoptimized: true,
  },
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/backend/.well-known/oauth-authorization-server",
      },
      {
        source: "/api/v1/operator-mcp/oauth/:path*",
        destination: "/backend/api/v1/operator-mcp/oauth/:path*",
      },
      // Google login (EE) redirects the browser back to
      // <APP_BASE_URL>/api/v1/ee/auth/google/callback. The OAuth state cookie
      // and the session cookie are both host-only, so the callback has to land
      // on the dashboard origin; this carries it to the backend from there.
      {
        source: "/api/v1/ee/auth/google/:path*",
        destination: "/backend/api/v1/ee/auth/google/:path*",
      },
      {
        source: "/:path*",
        has: [{ type: "host", value: "platform.radioso.dev" }],
        destination: "https://app.radioso.ai/:path*",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/embed/:path*",
        headers: embedSecurityHeaders,
      },
      {
        source: "/embed-frame",
        headers: embedSecurityHeaders,
      },
      {
        // The embed test page hosts the launcher like a customer's site, which usually sends no
        // microphone policy and so lets the launcher's `allow="microphone"` reach the frame, even
        // when the frame is on another origin.
        source: "/embed-test",
        headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=*, geolocation=()" }],
      },
      {
        // A shared Audience Pulse report is read by whoever holds the link: the link is the secret,
        // so it stays out of search indexes and out of Referer headers sent to anything it loads.
        source: "/pulse/:token",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        source: "/oauth/operator-mcp/consent",
        headers: [
          { key: "Content-Security-Policy", value: buildCspDirectives({ frameAncestors: "frame-ancestors 'none'" }) },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        // The reviewed-operation approval page records a signed-in approval decision, the same
        // kind of consequential, single-use action as the OAuth consent screen above, so it gets
        // the same anti-framing and no-cache treatment.
        source: "/oauth/operator-mcp/proposal/:proposalId",
        headers: [
          { key: "Content-Security-Policy", value: buildCspDirectives({ frameAncestors: "frame-ancestors 'none'" }) },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  webpack(config) {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': frontendRoot,
      '@/components': path.join(frontendRoot, 'components'),
      '@/lib': path.join(frontendRoot, 'lib'),
      '@radioso/agent-creation-contributions': agentCreationContributionsModule,
      // Enterprise frontend page packages are resolved by edition-gated alias,
      // not as frontend dependencies, to keep the OSS build free of EE packages.
      ...(edition === 'enterprise'
        ? {
            '@radioso/enterprise-operator-console': path.join(
              frontendRoot,
              '..',
              'ee',
              'packages',
              'operator-console',
            ),
          }
        : {}),
    }
    config.module.rules.push({
      test: /\.md$/i,
      type: "asset/source",
    })

    return config
  },
}

export default nextConfig
