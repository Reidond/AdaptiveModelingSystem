import { expect, type Page, test } from "@playwright/test";

/**
 * Brand: the header logo follows the light/dark theme, and the favicon files and the touch icon are served from
 * the site root with the right content types. Read-only (page views and GETs), so it also runs against the
 * production URL (`E2E_BASE_URL`).
 */

const PRODUCT_UK = "Інтелектуальна система адаптивного чисельного моделювання";

/** The mark's colours per theme (docs/brand/mark-*.svg), as the browser reports computed colours. */
const MARK = {
  light: { frame: "rgb(31, 95, 191)", curve: "rgb(110, 163, 245)" }, // --accent #1f5fbf; curve #6ea3f5
  dark: { frame: "rgb(110, 163, 245)", curve: "rgb(230, 234, 240)" }, // --accent #6ea3f5; curve #e6eaf0
} as const;
type Scheme = keyof typeof MARK;
const SCHEMES = Object.keys(MARK) as Scheme[];

/** A colour token as the browser computes it (the value a `color: var(--token)` element ends up with). */
async function token(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${n})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, name);
}

/** Computed paint of one part of the logo: `stroke` for the frame / mesh / curve, `fill` for the nodes. */
function paint(page: Page, part: "frame" | "mesh" | "curve" | "node", property: "stroke" | "fill") {
  return page
    .getByTestId("logo")
    .locator(`[data-part="${part}"]`)
    .first()
    .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
}

test.describe("header logo", () => {
  for (const scheme of SCHEMES) {
    for (const width of [375, 1024, 1440]) {
      test(`is visible next to the product name in the ${scheme} theme at ${width} px`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/");
        const header = page.getByRole("banner");
        const logo = header.getByTestId("logo");
        await expect(logo).toBeVisible();
        await expect(header.getByText(PRODUCT_UK)).toBeVisible();
        // Decorative: the name beside it is the accessible text, the mark has none of its own.
        await expect(logo).toHaveAttribute("aria-hidden", "true");

        const box = await logo.boundingBox();
        expect(box?.width).toBe(36);
        expect(box?.height).toBe(36);
        // The mark sits left of the name, on the same row (vertically inside the header's first row).
        const name = await header.getByText(PRODUCT_UK).boundingBox();
        expect(box && name && box.x + box.width <= name.x).toBe(true);
        // It never pushes the page sideways.
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }

    test(`takes its colours from the theme tokens in the ${scheme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/");
      await expect(page.getByTestId("logo")).toBeVisible();

      // The frame and the mesh follow --accent, the nodes are filled with it, the curve has its own token.
      const accent = await token(page, "--accent");
      expect(accent).toBe(MARK[scheme].frame);
      expect(await paint(page, "frame", "stroke")).toBe(accent);
      expect(await paint(page, "mesh", "stroke")).toBe(accent);
      expect(await paint(page, "node", "fill")).toBe(accent);
      const curve = await token(page, "--logo-curve");
      expect(curve).toBe(MARK[scheme].curve);
      expect(await paint(page, "curve", "stroke")).toBe(curve);
    });
  }

  test("switches with the theme toggle, without a reload or a second asset", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    const svgRequests: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.endsWith(".svg")) svgRequests.push(r.url());
    });
    await page.goto("/");
    const logo = page.getByTestId("logo");
    await expect(logo).toBeVisible();
    await logo.evaluate((el) => el.setAttribute("data-same-node", "yes"));
    expect(await paint(page, "frame", "stroke")).toBe(MARK.light.frame);

    await page.getByRole("button", { name: "Темна тема" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect.poll(() => paint(page, "frame", "stroke")).toBe(MARK.dark.frame);
    expect(await paint(page, "curve", "stroke")).toBe(MARK.dark.curve);
    expect(await paint(page, "node", "fill")).toBe(MARK.dark.frame);

    await page.getByRole("button", { name: "Світла тема" }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect.poll(() => paint(page, "frame", "stroke")).toBe(MARK.light.frame);
    expect(await paint(page, "curve", "stroke")).toBe(MARK.light.curve);

    // The same element was recoloured (inline mark), and nothing but the favicon was fetched as an SVG.
    await expect(logo).toHaveAttribute("data-same-node", "yes");
    expect(svgRequests.every((u) => new URL(u).pathname === "/favicon.svg")).toBe(true);
  });
});

test.describe("favicon and touch icon", () => {
  test("the document links the SVG icon, the PNG fallbacks, the touch icon and the theme colours", async ({
    page,
  }) => {
    await page.goto("/");
    const icons = page.locator('link[rel="icon"]');
    // The SVG icon comes first, so browsers that support it use it.
    await expect(icons.first()).toHaveAttribute("href", "/favicon.svg");
    await expect(icons.first()).toHaveAttribute("type", "image/svg+xml");
    await expect(page.locator('link[rel="icon"][sizes="32x32"]')).toHaveAttribute(
      "href",
      "/favicon-32.png",
    );
    await expect(page.locator('link[rel="icon"][sizes="16x16"]')).toHaveAttribute(
      "href",
      "/favicon-16.png",
    );
    const touch = page.locator('link[rel="apple-touch-icon"]');
    await expect(touch).toHaveAttribute("href", "/apple-touch-icon.png");
    await expect(touch).toHaveAttribute("sizes", "180x180");

    // theme-color is the page background (--bg) of each scheme.
    await expect(page.locator('meta[name="theme-color"][media*="light"]')).toHaveAttribute(
      "content",
      "#f5f6f8",
    );
    await expect(page.locator('meta[name="theme-color"][media*="dark"]')).toHaveAttribute(
      "content",
      "#0d1117",
    );
  });

  test("the icon files are served from the site root with the right content types", async ({
    request,
  }) => {
    const files = [
      { path: "/favicon.svg", type: "image/svg+xml" },
      { path: "/favicon-16.png", type: "image/png" },
      { path: "/favicon-32.png", type: "image/png" },
      { path: "/apple-touch-icon.png", type: "image/png" },
    ];
    for (const f of files) {
      const res = await request.get(f.path);
      expect(res.status(), f.path).toBe(200);
      // A missing file would fall back to the SPA's index.html (text/html) with a 200: the type tells them apart.
      expect(res.headers()["content-type"], f.path).toContain(f.type);
    }
  });

  // The SVG styles itself with an inline <style>. The production page CSP forbids that (style-src 'self'), so the
  // server gives static SVGs their own policy; under `pnpm e2e:build` (production build) these tests see it.
  test("the SVG icon has its own minimal CSP that allows inline styles and nothing else", async ({
    request,
  }) => {
    const csp = (await request.get("/favicon.svg")).headers()["content-security-policy"] ?? "";
    const directives = Object.fromEntries(
      csp.split(";").map((d) => {
        const [name, ...values] = d.trim().split(/\s+/);
        return [name ?? "", values] as const;
      }),
    );
    expect(directives["default-src"]).toEqual(["'none'"]);
    expect(directives["style-src"]).toEqual(["'unsafe-inline'"]);
    expect(directives["frame-ancestors"]).toEqual(["'none'"]);
    expect(directives["script-src"], "scripts fall back to default-src 'none'").toBeUndefined();
  });

  for (const scheme of SCHEMES) {
    test(`the SVG icon keeps its colours as an image and when opened directly (${scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/about");
      // As an image, the way a browser uses it as the tab icon: a pixel on the frame's left edge, drawn at 64 px.
      const pixel = await page.evaluate(async () => {
        const img = new Image();
        img.src = "/favicon.svg";
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 64;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(img, 0, 0, 64, 64);
        return Array.from(ctx?.getImageData(6, 16, 1, 1).data ?? []);
      });
      const [r, g, b] = MARK[scheme].frame.match(/\d+/g)?.map(Number) ?? [];
      expect(pixel).toEqual([r, g, b, 255]);

      // Opened directly it is its own document: the inline <style> must not be blocked by its CSP.
      await page.goto("/favicon.svg");
      const stroke = await page
        .locator("rect")
        .evaluate((el) => getComputedStyle(el).getPropertyValue("stroke"));
      expect(stroke).toBe(MARK[scheme].frame);
    });
  }

  test("the SVG icon switches colours with prefers-color-scheme; the PNGs have their sizes", async ({
    request,
  }) => {
    const svg = await (await request.get("/favicon.svg")).text();
    expect(svg).toContain("<svg");
    expect(svg).toContain("prefers-color-scheme: dark");

    // PNG: 8-byte signature, then the IHDR chunk with the width and height as big-endian 32-bit integers.
    for (const [path, size] of [
      ["/favicon-16.png", 16],
      ["/favicon-32.png", 32],
      ["/apple-touch-icon.png", 180],
    ] as const) {
      const body = await (await request.get(path)).body();
      expect(body.subarray(0, 8).toString("hex"), `${path} signature`).toBe("89504e470d0a1a0a");
      expect(body.readUInt32BE(16), `${path} width`).toBe(size);
      expect(body.readUInt32BE(20), `${path} height`).toBe(size);
    }
  });
});
