import { Cloud, Cpu, Server } from "lucide-react";

import {
  ClaudeLogo,
  GeminiLogo,
  OpenAiLogo,
  OpenRouterLogo,
  TheSvgLogo,
  XaiLogo,
} from "@/components/ui/icons/brands";
import { getProvider } from "@/lib/ai/providers";

/**
 * Brand marks served by the same icon CDN as the integration tiles (slug and
 * variant), for providers without an inlined mark.
 */
const CDN_MARKS: Record<string, { slug: string; alt: string; variant?: string }> = {
  groq: { slug: "groq", alt: "Groq" },
  deepseek: { slug: "deepseek", alt: "DeepSeek", variant: "color" },
  mistral: { slug: "mistral-ai", alt: "Mistral AI" },
  togetherai: { slug: "together-ai", alt: "Together AI", variant: "light" },
  fireworks: { slug: "fireworks", alt: "Fireworks AI", variant: "color" },
  azure: { slug: "microsoft-azure", alt: "Azure" },
  ollama: { slug: "ollama", alt: "Ollama" },
};

/**
 * Brand mark when we have one, otherwise a neutral icon that fits the kind, so
 * each provider tile is recognisable at a glance.
 */
export function ProviderLogo({
  id,
  className,
}: {
  id: string | null | undefined;
  className?: string;
}) {
  switch (id) {
    case "openai":
      return <OpenAiLogo className={className} />;
    case "anthropic":
      return <ClaudeLogo className={className} />;
    case "google":
      return <GeminiLogo className={className} />;
    case "xai":
      return <XaiLogo className={className} />;
    case "openrouter":
      return <OpenRouterLogo className={className} />;
  }
  const mark = id ? CDN_MARKS[id] : undefined;
  if (mark) {
    return (
      <TheSvgLogo
        slug={mark.slug}
        alt={mark.alt}
        variant={mark.variant}
        className={className}
      />
    );
  }
  const info = id ? getProvider(id) : undefined;
  if (info?.allowPrivateHosts) {
    return <Server className={className} aria-hidden />;
  }
  if (info?.kind === "azure") {
    return <Cloud className={className} aria-hidden />;
  }
  return <Cpu className={className} aria-hidden />;
}
