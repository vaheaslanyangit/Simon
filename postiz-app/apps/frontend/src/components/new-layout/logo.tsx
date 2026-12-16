'use client';

export const Logo = () => {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/lunartech-logo.png"
      alt="LUNARTECH"
      width="60"
      height="60"
      className="mt-[8px] min-w-[60px] min-h-[60px]"
      style={{ objectFit: 'contain', padding: '4px' }}
    />
  );
};
