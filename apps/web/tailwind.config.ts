import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "-apple-system", "sans-serif"],
        serif: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: [
          "var(--font-mono)",
          "ui-monospace",
          "SFMono-Regular",
          "monospace",
        ],
      },
      colors: {
        bone: "var(--bg)",
        surface: "var(--surface)",
        "surface-2": "var(--surface-2)",
        memo: "var(--memo)",
        "memo-2": "var(--memo-2)",
        ink: "var(--ink)",
        "ink-dim": "var(--ink-dim)",
        "ink-faint": "var(--ink-faint)",
        rule: "var(--rule)",
        "rule-soft": "var(--rule-soft)",
        gold: "var(--gold)",
        "gold-fill": "var(--gold-fill)",
        "gold-fill-hover": "var(--gold-fill-hover)",
        "on-gold": "var(--on-gold)",
        ok: "var(--ok)",
        review: "var(--review)",
        reject: "var(--reject)",
      },
    },
  },
  plugins: [],
};

export default config;
