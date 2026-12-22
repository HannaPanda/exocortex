import { OutboundLink } from '@/components/outbound-link';
import { webAddressParts } from '@/lib/web-address-parts';

/**
 * Plain text whose web addresses can be clicked (issue #415). The text stays
 * plain: no Markdown, no HTML, and a link always shows the address it opens.
 */
export function LinkedText({ text }: { text: string }) {
  let offset = 0;
  return webAddressParts(text).map((part) => {
    const key = offset;
    offset += part.text.length;
    if (part.kind === 'text') return part.text;
    return (
      <OutboundLink
        key={key}
        href={part.href}
        className="underline underline-offset-2 wrap-anywhere hover:text-foreground"
      >
        {part.text}
      </OutboundLink>
    );
  });
}
