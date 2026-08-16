This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## APA 7 Coverage

La matriz técnica de cobertura APA 7 y sus límites actuales está documentada en [docs/apa7-coverage-checklist.md](docs/apa7-coverage-checklist.md).

## IEEE 830 (SRS)

Las solicitudes de especificaciones de requisitos IEEE 830 se enrutan a una revisión SRS dedicada, independiente del estilo de citas IEEE. La cobertura, sus límites y la advertencia sobre ISO/IEC/IEEE 29148:2018 están documentadas en [docs/ieee830-coverage-checklist.md](docs/ieee830-coverage-checklist.md).

## Search Quota Handling

- `GEMINI_QUOTA_COOLDOWN_MS`: tiempo de espera (en milisegundos) para pausar nuevas búsquedas de Gemini Search después de detectar `429` por cuota agotada.
	- Valor por defecto: `600000` (10 minutos).
	- Durante ese cooldown, el sistema usa fallback bibliográfico público cuando aplica.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
