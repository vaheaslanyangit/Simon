import React from 'react';

// LUNARTECH badge (public/lunartech-logo.png), the only logo file used.
export const LogoTextComponent = () => {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/lunartech-logo.png"
      alt="LUNARTECH"
      width="48"
      height="48"
      style={{ width: '48px', height: '48px', alignSelf: 'flex-start' }}
    />
  );
};
