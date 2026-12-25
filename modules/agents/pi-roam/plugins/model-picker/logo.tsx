import { builtInKindOf, BUILT_IN_PROVIDERS } from "@earendil-works/pi-roam/v1/providers";
import { PiMark } from "@earendil-works/pi-roam/v1/web";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import { useId } from "react";

// Match the catalog name, never the editable account name. Use Pi's bundled
// marks except for Claude's starburst and the Antigravity plugin's arch.
export function Logo({ name, size = 18 }: { name: string; size?: number }) {
  const gradient = useId();
  if (name === "Antigravity") return <svg aria-hidden width={size} height={size} viewBox="0 0 24 24">
    <defs>
      <linearGradient id={gradient} x2=".12" y2="1">
        <stop stopColor="#ea5148" /><stop offset=".32" stopColor="#fbbc04" />
        <stop offset=".5" stopColor="#34b98a" /><stop offset=".72" stopColor="#4285f4" />
        <stop offset="1" stopColor="#bc8bee" />
      </linearGradient>
    </defs>
    <path fill={`url(#${gradient})`} d="M0 22C6 16 6 1 12 1S18 16 24 22C18 22 15 11 12 11S6 22 0 22" />
  </svg>;
  if (name === "Anthropic" || name === "Claude") return <svg aria-hidden width={size} height={size}
    viewBox="-12 -12 24 24" fill="#d97757">
    {[11, 10, 12, 10, 11, 10, 12, 10, 11, 12, 10, 11].map((r, i) =>
      <path key={i} transform={`rotate(${i * 30 + 9})`} d={`M-1.6 0 L-.8 -${r} h1.6 L1.6 0Z`} />)}
  </svg>;
  if (name === "Pi") return <PiMark size={size} />;
  const type = BUILT_IN_PROVIDERS.find(p => p.name === name);
  const kind = type && builtInKindOf(type.providerType);
  return kind ? <ProviderMark kind={kind.name} name={name} size={size + "px"} /> :
    <span aria-hidden>{name.charAt(0).toUpperCase()}</span>;
}
