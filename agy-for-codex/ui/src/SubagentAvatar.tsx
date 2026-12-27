import React from 'react';

export type AvatarStatus = 'running' | 'approval' | 'question' | 'idle' | 'failed' | 'cancelled';

function hashId(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface GlyphProps {
  uid: string;
}

const GLYPHS: Array<(props: GlyphProps) => React.ReactNode> = [
  // 0: Lavender hash / lattice
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#d4b5ff" />
          <stop offset="100%" stopColor="#8b62d9" />
        </linearGradient>
      </defs>
      <rect x="6.6" y="2.6" width="2.6" height="14.8" rx="1.2" fill={`url(#${uid}-g)`} />
      <rect x="11.2" y="2.6" width="2.6" height="14.8" rx="1.2" fill={`url(#${uid}-g)`} opacity="0.88" />
      <rect x="2.6" y="6.4" width="14.8" height="2.6" rx="1.2" fill="#c7a3ff" />
      <rect x="2.6" y="11" width="14.8" height="2.6" rx="1.2" fill={`url(#${uid}-g)`} />
    </>
  ),
  // 1: Coral 4-petal clover / quatrefoil
  ({ uid }) => (
    <>
      <defs>
        <radialGradient id={`${uid}-g`} cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#ff9b8f" />
          <stop offset="65%" stopColor="#eb5a4e" />
          <stop offset="100%" stopColor="#b8342a" />
        </radialGradient>
      </defs>
      <circle cx="6.7" cy="6.7" r="3.9" fill={`url(#${uid}-g)`} />
      <circle cx="13.3" cy="6.7" r="3.9" fill={`url(#${uid}-g)`} />
      <circle cx="6.7" cy="13.3" r="3.9" fill={`url(#${uid}-g)`} />
      <circle cx="13.3" cy="13.3" r="3.9" fill={`url(#${uid}-g)`} />
      <circle cx="10" cy="10" r="2.1" fill="#591814" opacity="0.65" />
    </>
  ),
  // 2: Ocean faceted orb / globe
  ({ uid }) => (
    <>
      <defs>
        <radialGradient id={`${uid}-g`} cx="32%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#9ed0ff" />
          <stop offset="55%" stopColor="#4c93f5" />
          <stop offset="100%" stopColor="#265ec2" />
        </radialGradient>
      </defs>
      <circle cx="10" cy="10" r="7.6" fill={`url(#${uid}-g)`} />
      <path d="M5.2 5.4c3.4 1.3 6.2 1.3 9.6 0" fill="none" stroke="#c8e5ff" strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
      <path d="M4.6 13.8c3.6-1.5 7.2-1.5 10.8 0" fill="none" stroke="#1b4391" strokeWidth="1.2" strokeLinecap="round" opacity="0.55" />
      <ellipse cx="10" cy="10" rx="3.4" ry="7.4" fill="none" stroke="#bce0ff" strokeWidth="1.1" opacity="0.5" />
    </>
  ),
  // 3: Amethyst 4-diamond constellation
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#dfb8ff" />
          <stop offset="100%" stopColor="#894ee6" />
        </linearGradient>
      </defs>
      <path d="M10 1.8L12.7 5.2L10 8.6L7.3 5.2Z" fill="#d9b0ff" />
      <path d="M10 11.4L12.7 14.8L10 18.2L7.3 14.8Z" fill={`url(#${uid}-g)`} />
      <path d="M5.2 7.3L8.6 10L5.2 12.7L1.8 10Z" fill={`url(#${uid}-g)`} />
      <path d="M14.8 7.3L18.2 10L14.8 12.7L11.4 10Z" fill="#b783ff" />
    </>
  ),
  // 4: Emerald botanical starburst / leaf
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#99f0a8" />
          <stop offset="100%" stopColor="#2ca652" />
        </linearGradient>
      </defs>
      <g transform="translate(10 10)">
        {[0, 51, 102, 154, 205, 257, 308].map((deg) => (
          <path
            key={deg}
            d="M0 0 C-1.6 -2.6 -1.5 -6.2 0 -7.9 C1.5 -6.2 1.6 -2.6 0 0 Z"
            fill={`url(#${uid}-g)`}
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="1.6" fill="#175c2c" />
      </g>
    </>
  ),
  // 5: Cyan 6-petal blossom
  ({ uid }) => (
    <>
      <defs>
        <radialGradient id={`${uid}-g`} cx="40%" cy="35%" r="70%">
          <stop offset="0%" stopColor="#a3f4ff" />
          <stop offset="65%" stopColor="#3bc8db" />
          <stop offset="100%" stopColor="#1b8499" />
        </radialGradient>
      </defs>
      <g transform="translate(10 10)">
        {[0, 60, 120, 180, 240, 300].map((deg) => (
          <ellipse key={deg} cx="0" cy="-4.7" rx="2.4" ry="3.3" fill={`url(#${uid}-g)`} transform={`rotate(${deg})`} />
        ))}
        <circle cx="0" cy="0" r="2.2" fill="#c7fbff" />
      </g>
    </>
  ),
  // 6: Sky-blue 4-blade pinwheel / aperture
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#9fd0ff" />
          <stop offset="100%" stopColor="#347ae0" />
        </linearGradient>
      </defs>
      <g transform="translate(10 10)">
        {[0, 90, 180, 270].map((deg) => (
          <path
            key={deg}
            d="M0.6 -0.6 C0.6 -5.2 4.6 -7.6 7.4 -4.8 C7.4 -1.6 4.4 -0.6 0.6 -0.6 Z"
            fill={`url(#${uid}-g)`}
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="1.8" fill="#163b7a" />
      </g>
    </>
  ),
  // 7: Warm golden marigold / daisy
  ({ uid }) => (
    <>
      <defs>
        <radialGradient id={`${uid}-g`} cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#ffec99" />
          <stop offset="60%" stopColor="#f5c236" />
          <stop offset="100%" stopColor="#c78812" />
        </radialGradient>
      </defs>
      <g transform="translate(10 10)">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
          <ellipse key={deg} cx="0" cy="-5.1" rx="2.1" ry="2.9" fill={`url(#${uid}-g)`} transform={`rotate(${deg})`} />
        ))}
        <circle cx="0" cy="0" r="3.1" fill="#b86c08" />
        <circle cx="-0.7" cy="-0.7" r="1.2" fill="#ffe17d" opacity="0.6" />
      </g>
    </>
  ),
  // 8: Mint layered crescent pearl
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#aaf2d2" />
          <stop offset="100%" stopColor="#2ca67a" />
        </linearGradient>
      </defs>
      <circle cx="10" cy="10" r="7.6" fill={`url(#${uid}-g)`} />
      <circle cx="10" cy="11.4" r="5.2" fill="#1b6e52" opacity="0.45" />
      <circle cx="10" cy="12.6" r="3.1" fill="#b7fae0" opacity="0.85" />
    </>
  ),
  // 9: Rose crystal prism
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffb3cf" />
          <stop offset="100%" stopColor="#d9467e" />
        </linearGradient>
      </defs>
      <polygon points="10,2 17,7.5 14.2,17.2 5.8,17.2 3,7.5" fill={`url(#${uid}-g)`} />
      <polygon points="10,2 14.2,17.2 5.8,17.2" fill="#ffd1e3" opacity="0.32" />
      <polygon points="10,2 17,7.5 10,10.5" fill="#9c2251" opacity="0.28" />
    </>
  ),
  // 10: Tangerine hex rosette
  ({ uid }) => (
    <>
      <defs>
        <radialGradient id={`${uid}-g`} cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#ffc794" />
          <stop offset="65%" stopColor="#f2833d" />
          <stop offset="100%" stopColor="#bf4f19" />
        </radialGradient>
      </defs>
      <g transform="translate(10 10)">
        {[0, 60, 120, 180, 240, 300].map((deg) => (
          <circle key={deg} cx="0" cy="-4.3" r="3" fill={`url(#${uid}-g)`} transform={`rotate(${deg})`} />
        ))}
        <circle cx="0" cy="0" r="2.4" fill="#70280a" opacity="0.7" />
      </g>
    </>
  ),
  // 11: Periwinkle compass star
  ({ uid }) => (
    <>
      <defs>
        <linearGradient id={`${uid}-g`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#bac6ff" />
          <stop offset="100%" stopColor="#5867e8" />
        </linearGradient>
      </defs>
      <path d="M10 1.8 L12.3 7.7 L18.2 10 L12.3 12.3 L10 18.2 L7.7 12.3 L1.8 10 L7.7 7.7 Z" fill={`url(#${uid}-g)`} />
      <circle cx="10" cy="10" r="2.1" fill="#e0e6ff" />
    </>
  )
];

export function SubagentAvatar({
  taskId,
  size = 20,
  status = 'idle'
}: {
  taskId: string;
  size?: number;
  status?: AvatarStatus;
}) {
  const hash = hashId(taskId || 'agy');
  const idx = hash % GLYPHS.length;
  const uid = `agyav-${idx}-${hash.toString(36).slice(0, 6)}`;
  const renderGlyph = GLYPHS[idx];
  const muted = status === 'cancelled';

  return (
    <span
      className="agy-avatar-wrap"
      data-status={status}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        className="agy-avatar-svg"
        style={muted ? { opacity: 0.55, filter: 'grayscale(0.35)' } : undefined}
      >
        {renderGlyph({ uid })}
      </svg>
    </span>
  );
}
