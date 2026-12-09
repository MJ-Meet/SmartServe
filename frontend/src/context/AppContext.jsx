import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useHealthCheck } from '../hooks/useHealthCheck';
import { registerRestaurantIdProvider } from '../services/apiClient';
import { isSupabaseConfigured } from '../services/supabaseClient';

const AppContext = createContext(null);

/**
 * Global application context.
 * Holds live API health telemetry and the active multi-restaurant workspace slot.
 * Synchronously updates activeRestaurantIdRef so Axios interceptors always read
 * the latest selected restaurant ID without circular imports or stale closures.
 */
export function AppProvider({ children }) {
  const healthState = useHealthCheck();
  const [activeRestaurant, setActiveRestaurantState] = useState(null);
  const activeRestaurantIdRef = useRef(null);

  activeRestaurantIdRef.current = activeRestaurant?.id || null;

  const setActiveRestaurant = useCallback((nextRestaurant) => {
    activeRestaurantIdRef.current = nextRestaurant?.id || null;
    setActiveRestaurantState(nextRestaurant);
  }, []);

  useEffect(() => {
    const unregister = registerRestaurantIdProvider(() => activeRestaurantIdRef.current);
    return unregister;
  }, []);

  const value = useMemo(
    () => ({
      ...healthState,
      activeRestaurant,
      setActiveRestaurant,
      supabaseConfigured: isSupabaseConfigured,
    }),
    [healthState, activeRestaurant, setActiveRestaurant]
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
