import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { discoverSiteUrls } from "../../src/index.js";

type Answer = { status?: number; body: string; contentType?: string };

describe("discovering a site's candidate URLs", () => {
  let servers: Server[] = [];
  const requests: string[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    servers = [];
    requests.length = 0;
  });

  const site = async (answers: Record<string, Answer>) => {
    const server = createServer((req, res) => {
      const path = req.url ?? "";
      requests.push(path);
      const answer = answers[path];
      if (!answer) {
        res.writeHead(404).end("");
        return;
      }
      res.writeHead(answer.status ?? 200, { "content-type": answer.contentType ?? "text/html" }).end(answer.body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const sitemap = (...urls: string[]) =>
    `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;

  it("lists sitemap pages then homepage links, each with its path depth, shallowest first", async () => {
    const answers: Record<string, Answer> = {};
    const base = await site(answers);
    answers["/robots.txt"] = { body: `Sitemap: ${base}/map.xml`, contentType: "text/plain" };
    answers["/map.xml"] = {
      body: sitemap(`${base}/blog/2024/post`, `${base}/pricing`, `${base}/about`),
      contentType: "application/xml",
    };
    answers["/"] = {
      body: '<html><body><a href="/contact">c</a><a href="/about/team">t</a><a href="https://other.example/x">x</a></body></html>',
    };

    const found = await discoverSiteUrls({ baseUrl: base, max: 50 });

    expect(found.map((entry) => entry.url)).toEqual([
      `${base}/pricing`,
      `${base}/about`,
      `${base}/contact`,
      `${base}/about/team`,
      `${base}/blog/2024/post`,
    ]);
    expect(found.map((entry) => entry.depth)).toEqual([1, 1, 1, 2, 3]);
  });

  it("probes /sitemap.xml when robots.txt lists none, and follows a sitemap index one level", async () => {
    const answers: Record<string, Answer> = {};
    const base = await site(answers);
    answers["/sitemap.xml"] = {
      body: `<sitemapindex><sitemap><loc>${base}/pages.xml</loc></sitemap></sitemapindex>`,
      contentType: "application/xml",
    };
    answers["/pages.xml"] = { body: sitemap(`${base}/faq`, `${base}/faq`), contentType: "application/xml" };

    const found = await discoverSiteUrls({ baseUrl: base, max: 50 });

    expect(found.map((entry) => entry.url)).toEqual([`${base}/faq`]);
  });

  it("keeps only same-site pages, drops duplicates and fragments, and stops at max", async () => {
    const answers: Record<string, Answer> = {};
    const base = await site(answers);
    answers["/robots.txt"] = { body: `Sitemap: ${base}/map.xml`, contentType: "text/plain" };
    answers["/map.xml"] = {
      body: sitemap(`${base}/a`, `${base}/a#top`, `https://elsewhere.example/b`, `${base}/c`, `${base}/d`),
      contentType: "application/xml",
    };

    const found = await discoverSiteUrls({ baseUrl: base, max: 2 });

    expect(found.map((entry) => entry.url)).toEqual([`${base}/a`, `${base}/c`]);
  });

  it("returns what it could read when the sitemap and homepage fail", async () => {
    const base = await site({});

    await expect(discoverSiteUrls({ baseUrl: base, max: 10 })).resolves.toEqual([]);
  });

  it("asks the navigation guard before every request", async () => {
    const answers: Record<string, Answer> = { "/": { body: "<html></html>" } };
    const base = await site(answers);
    const guarded: string[] = [];

    await discoverSiteUrls({ baseUrl: base, max: 10, validateNavigationUrl: (url) => { guarded.push(url); } });

    expect(guarded.length).toBeGreaterThan(0);
    expect(guarded.every((url) => url.startsWith(base))).toBe(true);
  });

  it("stops reading sitemaps once its total time budget is spent, keeping what it has", async () => {
    const answers: Record<string, Answer> = {};
    const slow = createServer((req, res) => {
      const path = req.url ?? "";
      const answer = answers[path];
      if (!answer) {
        res.writeHead(404).end("");
        return;
      }
      setTimeout(() => res.writeHead(200, { "content-type": answer.contentType ?? "text/html" }).end(answer.body), path.startsWith("/map") ? 120 : 0);
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
    servers.push(slow);
    const base = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
    answers["/robots.txt"] = { body: [1, 2, 3, 4, 5].map((n) => `Sitemap: ${base}/map${n}.xml`).join("\n"), contentType: "text/plain" };
    for (const n of [1, 2, 3, 4, 5]) {
      answers[`/map${n}.xml`] = { body: sitemap(`${base}/page${n}`), contentType: "application/xml" };
    }

    const startedAt = Date.now();
    const found = await discoverSiteUrls({ baseUrl: base, max: 50, limits: { timeBudgetMs: 200 } });

    expect(Date.now() - startedAt).toBeLessThan(450);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(5);
  });

  it("holds at most maxRawUrls candidates however many a sitemap lists", async () => {
    const answers: Record<string, Answer> = {};
    const base = await site(answers);
    answers["/sitemap.xml"] = {
      body: sitemap(...Array.from({ length: 500 }, (_, index) => `${base}/p${index}`)),
      contentType: "application/xml",
    };

    const found = await discoverSiteUrls({ baseUrl: base, max: 1_000, limits: { maxRawUrls: 40 } });

    expect(found).toHaveLength(40);
  });

  it("lists at most a handful of the sitemaps robots.txt names", async () => {
    const answers: Record<string, Answer> = {};
    const base = await site(answers);
    answers["/robots.txt"] = { body: Array.from({ length: 30 }, (_, n) => `Sitemap: ${base}/m${n}.xml`).join("\n"), contentType: "text/plain" };
    for (let n = 0; n < 30; n += 1) answers[`/m${n}.xml`] = { body: sitemap(`${base}/q${n}`), contentType: "application/xml" };

    const found = await discoverSiteUrls({ baseUrl: base, max: 100 });

    expect(found.length).toBeLessThanOrEqual(10);
  });
});
