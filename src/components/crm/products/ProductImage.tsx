import { ImageOff } from "lucide-react";

/** https only: the catalog image host is external; next/image is deliberately not used (no remotePatterns). */
export function ProductImage({ url, alt, className }: { url: string | null; alt: string; className: string }) {
  if (!url || !url.startsWith("https://")) {
    return (
      <span className={`${className} flex items-center justify-center rounded-md bg-oboya-soft-white text-muted-foreground`}>
        <ImageOff className="size-4" aria-hidden />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- external catalog host, not in next/image remotePatterns
    <img src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" className={`${className} rounded-md object-cover`} />
  );
}
