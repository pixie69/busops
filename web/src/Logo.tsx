export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#000099" />
      <path d="M9 9.5a2.5 2.5 0 0 1 2.5-2.5h9A2.5 2.5 0 0 1 23 9.5V21a1 1 0 0 1-1 1h-1v2h-2.5v-2h-5V24H11v-2h-1a1 1 0 0 1-1-1Zm2 1V15h10v-4.5Zm1.5 7.5a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Zm7 0a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Z" fill="#fff" />
    </svg>
  );
}
