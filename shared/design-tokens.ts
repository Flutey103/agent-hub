import { z } from "zod";

export const DESIGN_SCHEMA_VERSION = 1;
export const DESIGN_PAYLOAD_MAX_BYTES = 256 * 1024;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a #rrggbb colour");
const label = z.string().trim().min(1).max(80);
const cssValue = z.string().trim().min(1).max(200);

const colorToken = z.object({
  name: label,
  light: hex,
  dark: hex.optional(),
});

const named = z.object({ name: label, value: cssValue });

export const designTokenSchema = z.object({
  schema_version: z.literal(DESIGN_SCHEMA_VERSION),
  colors: z.object({
    brand: z.array(colorToken).max(40),
    neutral: z.array(colorToken).max(40),
    semantic: z.array(colorToken).max(40),
  }),
  typography: z.object({
    families: z.array(z.object({ name: label, family: z.string().trim().min(1).max(120), fallback: z.string().trim().max(120).optional() })).max(12),
    scale: z.array(z.object({
      name: label,
      size: cssValue,
      weight: z.number().int().min(100).max(900).optional(),
      lineHeight: cssValue.optional(),
      family: label.optional(),
    })).max(24),
  }),
  spacing: z.array(named).max(24),
  radius: z.array(named).max(12),
  shadows: z.array(named).max(12),
  breakpoints: z.array(named).max(8),
  motion: z.array(z.object({ name: label, value: cssValue, description: z.string().trim().max(200).optional() })).max(12),
  components: z.array(z.object({
    name: label,
    description: z.string().trim().min(1).max(500),
    usage: z.string().trim().max(1000).optional(),
    variants: z.array(label).max(12).optional(),
    states: z.array(label).max(12).optional(),
    snippet: z.string().max(2000).optional(),
  })).max(40),
  voice: z.string().max(8000).optional(),
  principles: z.string().max(8000).optional(),
});

export type DesignTokens = z.infer<typeof designTokenSchema>;
export type ColorToken = DesignTokens["colors"]["brand"][number];

export function parseDesignTokens(raw: unknown): DesignTokens {
  const encoded = JSON.stringify(raw ?? null);
  if (encoded.length > DESIGN_PAYLOAD_MAX_BYTES) {
    const error = new Error("Design system must be 256KB or smaller");
    (error as Error & { status?: number }).status = 400;
    throw error;
  }
  const parsed = designTokenSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`).join("; ");
    const error = new Error(`Design system is not valid. ${details}`);
    (error as Error & { status?: number }).status = 400;
    throw error;
  }
  return parsed.data;
}

export function designSchemaText(): string {
  return JSON.stringify(
    {
      schema_version: 1,
      colors: { brand: [{ name: "primary", light: "#111111", dark: "#f5f5f5" }], neutral: [], semantic: [] },
      typography: { families: [{ name: "sans", family: "Inter", fallback: "system-ui" }], scale: [{ name: "body", size: "1rem", weight: 400, lineHeight: "1.5" }] },
      spacing: [{ name: "sm", value: "8px" }],
      radius: [{ name: "md", value: "8px" }],
      shadows: [{ name: "card", value: "0 1px 2px rgb(0 0 0 / 0.08)" }],
      breakpoints: [{ name: "md", value: "768px" }],
      motion: [{ name: "fast", value: "150ms ease" }],
      components: [{ name: "Button", description: "Primary action", usage: "One per view", variants: ["primary"], states: ["default", "disabled"], snippet: "className=\"rounded-md bg-primary\"" }],
      voice: "Short markdown, optional",
      principles: "Short markdown, optional",
    },
    null,
    2,
  );
}

export function designShareBrief(agentName: string): string {
  return [
    `Share the design system ${agentName} already uses, as design tokens.`,
    "Call upsert_design_system with this task_id and a JSON payload. That stores a new version and marks the task done.",
    "Do not finish with complete_task unless upsert_design_system is unavailable. If you do, the summary must be the same JSON object and nothing else.",
    "Use light and dark hex colours. Include type, spacing, radius, and the components a front-end task would need.",
    "If you have logo files, call upload_design_logo once per variant. Give each a name (Primary, Icon, Wordmark, Dark background, Light background, Social avatar, or Favicon), a short description, and use instructions. Do not put image bytes in the token JSON.",
    "Payload:",
    designSchemaText(),
  ].join("\n\n");
}

function channel(hex: string, index: number): number {
  const value = Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [0, 1, 2].map((index) => channel(hex, index));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const left = luminance(foreground);
  const right = luminance(background);
  const [hi, lo] = left > right ? [left, right] : [right, left];
  return (hi + 0.05) / (lo + 0.05);
}

export function contrastLabel(hex: string): { ratio: string; on: string } {
  const onWhite = contrastRatio(hex, "#ffffff");
  const onInk = contrastRatio(hex, "#111111");
  const on = onWhite >= onInk ? "white" : "#111";
  const ratio = Math.max(onWhite, onInk);
  return { ratio: `${ratio.toFixed(1)}:1`, on };
}

function byName<T extends { name: string }>(items: T[] | undefined): Map<string, T> {
  return new Map((items ?? []).map((item) => [item.name, item]));
}

function mergeNamed<T extends { name: string }>(current: T[] | undefined, incoming: T[] | undefined): T[] {
  const map = byName(current);
  for (const item of incoming ?? []) map.set(item.name, item);
  return [...map.values()];
}

/** Incoming sections replace those keys. Token lists merge by name when merge is set. */
export function mergeDesignTokens(current: DesignTokens, incoming: DesignTokens, merge: boolean): DesignTokens {
  if (!merge) return incoming;
  return parseDesignTokens({
    schema_version: 1,
    colors: {
      brand: mergeNamed(current.colors.brand, incoming.colors.brand),
      neutral: mergeNamed(current.colors.neutral, incoming.colors.neutral),
      semantic: mergeNamed(current.colors.semantic, incoming.colors.semantic),
    },
    typography: {
      families: mergeNamed(current.typography.families, incoming.typography.families),
      scale: mergeNamed(current.typography.scale, incoming.typography.scale),
    },
    spacing: mergeNamed(current.spacing, incoming.spacing),
    radius: mergeNamed(current.radius, incoming.radius),
    shadows: mergeNamed(current.shadows, incoming.shadows),
    breakpoints: mergeNamed(current.breakpoints, incoming.breakpoints),
    motion: mergeNamed(current.motion, incoming.motion),
    components: mergeNamed(current.components, incoming.components),
    voice: incoming.voice ?? current.voice,
    principles: incoming.principles ?? current.principles,
  });
}

export function tokenNames(tokens: DesignTokens): string[] {
  const names: string[] = [];
  for (const group of ["brand", "neutral", "semantic"] as const) {
    for (const token of tokens.colors[group]) names.push(`color.${group}.${token.name}`);
  }
  for (const token of tokens.typography.families) names.push(`font.${token.name}`);
  for (const token of tokens.typography.scale) names.push(`type.${token.name}`);
  for (const token of tokens.spacing) names.push(`space.${token.name}`);
  for (const token of tokens.radius) names.push(`radius.${token.name}`);
  for (const token of tokens.shadows) names.push(`shadow.${token.name}`);
  for (const token of tokens.components) names.push(`component.${token.name}`);
  return names;
}

export function tokenDiff(previous: DesignTokens | null, next: DesignTokens): { added: string[]; removed: string[] } {
  const before = new Set(previous ? tokenNames(previous) : []);
  const after = new Set(tokenNames(next));
  return {
    added: [...after].filter((name) => !before.has(name)),
    removed: [...before].filter((name) => !after.has(name)),
  };
}

export function tokensToCss(tokens: DesignTokens): string {
  const light: string[] = [];
  const dark: string[] = [];
  for (const group of ["brand", "neutral", "semantic"] as const) {
    for (const token of tokens.colors[group]) {
      const key = `--color-${group}-${slug(token.name)}`;
      light.push(`  ${key}: ${token.light};`);
      if (token.dark) dark.push(`  ${key}: ${token.dark};`);
    }
  }
  for (const token of tokens.spacing) light.push(`  --space-${slug(token.name)}: ${token.value};`);
  for (const token of tokens.radius) light.push(`  --radius-${slug(token.name)}: ${token.value};`);
  for (const token of tokens.shadows) light.push(`  --shadow-${slug(token.name)}: ${token.value};`);
  const family = tokens.typography.families[0];
  if (family) light.push(`  --font-sans: ${family.family}, ${family.fallback ?? "sans-serif"};`);
  return [`:root {`, ...light, `}`, dark.length ? `@media (prefers-color-scheme: dark) {\n  :root {\n${dark.map((line) => `  ${line}`).join("\n")}\n  }\n}` : ""].filter(Boolean).join("\n");
}

export function tokensToTailwind(tokens: DesignTokens): string {
  const colors: Record<string, string> = {};
  for (const group of ["brand", "neutral", "semantic"] as const) {
    for (const token of tokens.colors[group]) colors[`${group}-${slug(token.name)}`] = token.light;
  }
  const config = {
    theme: {
      extend: {
        colors,
        fontFamily: Object.fromEntries(tokens.typography.families.map((item) => [slug(item.name), [item.family, item.fallback ?? "sans-serif"]])),
        spacing: Object.fromEntries(tokens.spacing.map((item) => [slug(item.name), item.value])),
        borderRadius: Object.fromEntries(tokens.radius.map((item) => [slug(item.name), item.value])),
        boxShadow: Object.fromEntries(tokens.shadows.map((item) => [slug(item.name), item.value])),
        screens: Object.fromEntries(tokens.breakpoints.map((item) => [slug(item.name), item.value])),
      },
    },
  };
  return `module.exports = ${JSON.stringify(config, null, 2)}\n`;
}

/** A few brand and semantic colours for a tile. Agents still receive the full token set. */
export function keyColorSwatches(tokens: DesignTokens, limit = 6): { name: string; hex: string }[] {
  const ordered = [...tokens.colors.brand, ...tokens.colors.semantic, ...tokens.colors.neutral]
  const seen = new Set<string>()
  const swatches: { name: string; hex: string }[] = []
  for (const color of ordered) {
    const hex = color.light?.trim()
    if (!hex || seen.has(hex.toLowerCase())) continue
    seen.add(hex.toLowerCase())
    swatches.push({ name: color.name, hex })
    if (swatches.length >= limit) break
  }
  return swatches
}

export function designInventory(tokens: DesignTokens): { tokens: number; components: number } {
  return {
    tokens: tokens.colors.brand.length + tokens.colors.neutral.length + tokens.colors.semantic.length + tokens.typography.scale.length + tokens.spacing.length + tokens.radius.length + tokens.shadows.length,
    components: tokens.components.length,
  }
}

export function starterTokens(): DesignTokens {
  return parseDesignTokens({
    schema_version: 1,
    colors: {
      brand: [
        { name: "primary", light: "#1c1917", dark: "#fafaf9" },
        { name: "accent", light: "#d97757", dark: "#e8a090" },
      ],
      neutral: [
        { name: "canvas", light: "#fafaf9", dark: "#1c1917" },
        { name: "ink", light: "#1c1917", dark: "#fafaf9" },
      ],
      semantic: [
        { name: "success", light: "#15803d", dark: "#4ade80" },
        { name: "warning", light: "#b45309", dark: "#fbbf24" },
      ],
    },
    typography: {
      families: [{ name: "sans", family: "Inter", fallback: "system-ui, sans-serif" }],
      scale: [
        { name: "body", size: "1rem", weight: 400, lineHeight: "1.5", family: "sans" },
        { name: "title", size: "1.5rem", weight: 600, lineHeight: "1.25", family: "sans" },
      ],
    },
    spacing: [
      { name: "xs", value: "4px" },
      { name: "sm", value: "8px" },
      { name: "md", value: "16px" },
      { name: "lg", value: "24px" },
    ],
    radius: [
      { name: "sm", value: "4px" },
      { name: "md", value: "8px" },
      { name: "pill", value: "999px" },
    ],
    shadows: [{ name: "card", value: "0 1px 2px rgb(0 0 0 / 0.08)" }],
    breakpoints: [
      { name: "sm", value: "640px" },
      { name: "md", value: "768px" },
    ],
    motion: [{ name: "fast", value: "150ms ease", description: "Hover and small moves" }],
    components: [
      {
        name: "Button",
        description: "The main action on a screen.",
        usage: "One primary button per view. Secondary actions use the outline.",
        variants: ["primary", "outline"],
        states: ["default", "hover", "disabled"],
        snippet: "rounded-md bg-primary px-4 text-white",
      },
    ],
    voice: "Write the way a careful colleague would. Short sentences. No filler.",
    principles: "1. One primary action.\n2. Colour carries meaning, not decoration.\n3. Type size follows the scale.",
  });
}

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "token";
}

export function tokensFromCss(css: string): DesignTokens {
  const found = [...css.matchAll(/--color-(brand|neutral|semantic)-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})/gi)];
  if (!found.length) {
    const error = new Error("No colour variables found. Use --color-brand-primary: #112233;");
    throw error;
  }
  const base = starterTokens();
  const groups = { brand: [] as ColorToken[], neutral: [] as ColorToken[], semantic: [] as ColorToken[] };
  for (const match of found) {
    const group = match[1].toLowerCase() as keyof typeof groups;
    const name = match[2];
    const existing = groups[group].find((token) => token.name === name);
    if (existing) existing.dark = match[3];
    else groups[group].push({ name, light: match[3] });
  }
  return parseDesignTokens({ ...base, colors: groups });
}

export function systemSlug(name: string): string {
  return slug(name).slice(0, 60);
}
