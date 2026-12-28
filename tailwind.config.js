/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: ["class"],
    content: [
        "./src/**/*.{ts,tsx}",
        "./components/**/*.{ts,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                border: "hsl(var(--border))",
                input: "hsl(var(--input))",
                ring: "hsl(var(--ring))",
                background: "hsl(var(--background))",
                foreground: "hsl(var(--foreground))",
                primary: {
                    DEFAULT: "hsl(var(--primary))",
                    foreground: "hsl(var(--primary-foreground))",
                },
                secondary: {
                    DEFAULT: "hsl(var(--secondary))",
                    foreground: "hsl(var(--secondary-foreground))",
                },
                destructive: {
                    DEFAULT: "hsl(var(--destructive))",
                    foreground: "hsl(var(--destructive-foreground))",
                },
                muted: {
                    DEFAULT: "hsl(var(--muted))",
                    foreground: "hsl(var(--muted-foreground))",
                },
                accent: {
                    DEFAULT: "hsl(var(--accent))",
                    foreground: "hsl(var(--accent-foreground))",
                },
                popover: {
                    DEFAULT: "hsl(var(--popover))",
                    foreground: "hsl(var(--popover-foreground))",
                },
                card: {
                    DEFAULT: "hsl(var(--card))",
                    foreground: "hsl(var(--card-foreground))",
                },
            },
            // As escalas abaixo sobrescrevem os padroes do Tailwind de proposito:
            // deixam o visual mais leve em todas as telas sem editar cada pagina.
            fontFamily: {
                sans: ["var(--font-geist-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
                mono: ["var(--font-geist-mono)", "ui-monospace", "monospace"],
            },
            fontWeight: {
                bold: "600",
                extrabold: "600",
                black: "600",
            },
            letterSpacing: {
                wide: "0.01em",
                wider: "0.02em",
                widest: "0.04em",
            },
            borderRadius: {
                sm: "calc(var(--radius) - 4px)",
                md: "calc(var(--radius) - 2px)",
                lg: "var(--radius)",
                xl: "0.625rem",
                "2xl": "0.75rem",
                "3xl": "1rem",
            },
            boxShadow: {
                xs: "0 1px 2px 0 rgb(15 23 42 / 0.03)",
                sm: "0 1px 2px 0 rgb(15 23 42 / 0.04)",
                md: "0 2px 6px -1px rgb(15 23 42 / 0.06)",
                lg: "0 6px 16px -4px rgb(15 23 42 / 0.08)",
                xl: "0 12px 28px -8px rgb(15 23 42 / 0.12)",
                "2xl": "0 20px 40px -12px rgb(15 23 42 / 0.16)",
            },
        },
    },
    plugins: [require("tailwindcss-animate")],
}
