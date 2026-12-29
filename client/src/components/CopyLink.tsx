import { useRef, useState } from 'react';

// The full address of one of the app's screens, to send to somebody
export function appLink(screen: 'invite' | 'join', secret: string): string {
  // After the #, so the secret isn't sent to the server with the page request and logged
  return `${window.location.origin}${import.meta.env.BASE_URL}${screen}#${secret}`;
}

// A link with a button that copies it. The text can be selected by hand where the browser won't let
// a page write to the clipboard (over plain http, say).
export function CopyLink({ label, link }: { label: string; link: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      field.current?.select();
    }
  };

  return (
    <div className="stack-sm">
      <label className="field-label">
        {label}
        <input ref={field} className="field" readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>
      <button type="button" className="btn-primary" onClick={copy}>
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}
