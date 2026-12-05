export function CallIcon({ device, off = false }: { device: 'camera' | 'mic'; off?: boolean }) {
  return <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    {device === 'camera' ? <>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="m16 10 5-3v10l-5-3" />
    </> : <>
      <rect x="9" y="2.5" width="6" height="12" rx="3" />
      <path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3.5m-3 0h6" />
    </>}
    {off && <path d="m3 3 18 18" />}
  </svg>;
}
