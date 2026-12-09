import { createContext, useContext, useMemo, useState } from 'react';
import { useHealthCheck } from '../hooks/useHealthCheck';

const AppContext = createContext(null);

/**
 * Global application context.
 * Holds live API health telemetry and a multi-restaurant tenant context slot
 * prepared for future workspace switching (Customer / Owner / Kitchen / Waiter).
 */
export function AppProvider({ children }) {
  const healthState = useHealthCheck();
  const [activeRestaurant, setActiveRestaurant] = useState(null);

  const value = useMemo(
    () => ({
      ...healthState,
      activeRestaurant,
      setActiveRestaurant,
    }),
    [healthState, activeRestaurant]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const useAppContext = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return context;
};
