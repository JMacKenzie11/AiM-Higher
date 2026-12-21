// The weekly recap and a meeting's score video, in Vimeo's own player.
//
// Vimeo's paid plan gives each video its thumbnail and end card
// (Jason, 2026-12-21), so the player is left to do its own thing: it
// shows the thumbnail before play and the end card when the video
// finishes. Before that plan, the end screen was "More from" and the
// first frame black, so this player jumped back to the start and laid
// the cover over it (2026-11-23 to 2026-12-21, recap-rewind.ts).
export function RecapPlayer({ src, title = "Weekly recap video" }: { src: string; title?: string }) {
  return (
    <iframe
      src={src}
      title={title}
      allow="autoplay; fullscreen; picture-in-picture; clipboard-write"
      allowFullScreen
      loading="lazy"
    />
  );
}
