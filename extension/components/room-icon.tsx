const shapes = {
  play: <path d="m8 5 12 7-12 7Z" fill="currentColor" stroke="none" />,
  pause: <path d="M9 5v14m6-14v14" strokeWidth="2.5" />,
  invite: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m4-12v6m-3-3h6" /></>,
  break: <path d="M4 9h12v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Zm12 1h2a2.5 2.5 0 0 1 0 5h-2M3 21h18M8 3v3m4-3v3" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  collapse: <path d="m9 6 6 6-6 6" />,
  check: <path d="m5 12 4 4L19 6" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  x: <path d="M4 4h4l12 16h-4ZM20 4l-7 8m-2 1-7 7" />,
  whatsapp: <><path d="M20.5 11.7a8.5 8.5 0 0 1-12.4 7.5L4 20.4l1.2-4.1a8.5 8.5 0 1 1 15.3-4.6Z" /><path d="M9 8.5c-.7 0-1 1-.7 1.9a7.4 7.4 0 0 0 4.9 4.8c1 .3 2-.1 2-.8l-2.3-1.1-.8.7a5.2 5.2 0 0 1-2.5-2.4l.6-.9Z" /></>,
  facebook: <path d="M14.5 21v-8h2.8l.5-3.2h-3.3V8c0-.9.3-1.5 1.6-1.5H18V3.6c-.3 0-1.4-.2-2.5-.2-2.6 0-4.2 1.5-4.2 4.3v2.1H8V13h3.3v8Z" fill="currentColor" stroke="none" />,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 7 8.5 6 8.5-6" /></>,
  send: <path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13" />,
  settings: <><path d="m10 3-.6 2.5-1.9 1.1-2.5-.7-2 3.5 1.8 1.8v2.1L3 15.1l2 3.5 2.5-.7 1.9 1.1.6 2h4l.6-2 1.9-1.1 2.5.7 2-3.5-1.8-1.8v-2.1L21 9.4l-2-3.5-2.5.7-1.9-1.1L14 3Z" /><circle cx="12" cy="12" r="3" /></>,
  people: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 5.1a3 3 0 0 1 0 5.8m5 9.1v-2a4 4 0 0 0-3.4-4" /></>,
  emoji: <><path d="M20.9 13.5A9 9 0 1 1 10.5 3.1" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01M15.5 5.5h6m-3-3v6" /></>,
  chat: <path d="M20 11a7.5 7.5 0 0 1-7.5 7.5H5l1.3-3a7.5 7.5 0 1 1 13.7-4.5ZM9 10h7m-7 3h4" />,
  activity: <path d="M3 12h4l3-7 4 14 3-7h4" />,
  signal: <><path d="M4 19v-3" /><path d="M9 19v-6" /><path d="M14 19V9" /><path d="M19 19V5" /></>,
  sync: <path d="M20 4v5h-5M4 20v-5h5M5 9a7.5 7.5 0 0 1 12.4-3.1L20 9M4 15l2.6 3.1A7.5 7.5 0 0 0 19 15" />,
};

export function RoomIcon({ name }: { name: keyof typeof shapes }) {
  return <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    {shapes[name]}
  </svg>;
}
