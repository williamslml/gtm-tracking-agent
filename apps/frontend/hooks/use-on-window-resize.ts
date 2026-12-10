// Tremor useOnWindowResize [v0.0.2]
// Copia literal de https://github.com/tremorlabs/tremor/blob/main/src/hooks/useOnWindowResize.ts

import * as React from 'react';

export const useOnWindowResize = (handler: () => void) => {
  React.useEffect(() => {
    const handleResize = () => {
      handler();
    };
    handleResize();
    window.addEventListener('resize', handleResize);

    return () => window.removeEventListener('resize', handleResize);
  }, [handler]);
};
