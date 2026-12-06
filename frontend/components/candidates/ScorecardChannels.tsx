'use client';

type Channel = 'email' | 'whatsapp';

export default function ScorecardChannels({
  selected,
  onChange,
  disabled,
}: {
  selected: Channel[];
  onChange: (channels: Channel[]) => void;
  disabled: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="flex flex-wrap items-center gap-3">
      <legend className="sr-only">Scorecard delivery</legend>
      <span aria-hidden="true" className="text-xs text-text-secondary">
        Send scorecard
      </span>
      {(['email', 'whatsapp'] as const).map((channel) => (
        <label key={channel} className="inline-flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            className="accent-primary"
            checked={selected.includes(channel)}
            onChange={(event) =>
              onChange(event.target.checked ? [...selected, channel] : selected.filter((item) => item !== channel))
            }
          />
          {channel === 'email' ? 'Email' : 'WhatsApp'}
        </label>
      ))}
    </fieldset>
  );
}
