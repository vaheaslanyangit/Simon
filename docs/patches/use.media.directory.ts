import { useCallback } from 'react';
export const useMediaDirectory = () => {
  const set = useCallback((path: string) => {
    if (typeof path === 'string' && path.toLowerCase().endsWith('.pdf')) {
      return path.replace(/\.pdf$/i, '_thumb.jpg');
    }
    return path;
  }, []);
  return {
    set,
  };
};
