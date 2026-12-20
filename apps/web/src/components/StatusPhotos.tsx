/**
 * The photos attached to one status on a parcel's timeline — a rider's proof
 * of delivery, mostly. Each opens full size in a new tab.
 */
export function StatusPhotos({ photos }: { photos?: { id: string; url: string }[] }) {
  if (!photos?.length) return null;
  return (
    <div className="tl-photos">
      {photos.map((p, i) => (
        <a key={p.id} href={p.url} target="_blank" rel="noreferrer" title="Open full size">
          <img src={p.url} alt={`Status photo ${i + 1}`} loading="lazy" />
        </a>
      ))}
    </div>
  );
}
