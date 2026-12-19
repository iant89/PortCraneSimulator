import type { SVGProps } from 'react';

const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

export function LockIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" /></svg>;
}

export function UnlockIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 7.5-2M12 14v3" /></svg>;
}

export function MenuIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M4 6h16M4 12h16M4 18h16" /></svg>;
}

export function CheckIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="m5 12 4 4L19 6" /></svg>;
}

export function WarningIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M12 3 2.8 20h18.4L12 3Z" /><path d="M12 9v5M12 17.5v.1" /></svg>;
}
