export function H5PartyOption({ name, number, contactHint }: {
  name: string;
  number: string;
  contactHint?: string | null;
}) {
  return <span className="h5-party-option">
    <strong>{name}</strong>
    <span className="h5-party-option__details">
      <span>{number}</span>
      {contactHint && <span>{contactHint}</span>}
    </span>
  </span>;
}
