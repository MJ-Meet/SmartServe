import { AppError } from '../utils/AppError.js';

/**
 * Fetches the verified active restaurant and current user's membership details
 * required by the protected workspace shell using ONLY the caller's per-request
 * user-scoped Supabase client (strictly respecting PostgreSQL RLS).
 *
 * Must run AFTER requireAuth -> requireActiveProfile -> requireRestaurantRole.
 * Never exposes other users' profiles, internal quota tables, or service-role access.
 */
export const getCurrentRestaurantWorkspace = async ({ supabase, restaurantId, membership }) => {
  const { data: restaurant, error } = await supabase
    .from('restaurants')
    .select(
      'id, name, slug, description, contact_email, contact_phone, address_line1, address_city, address_state, address_postal_code, address_country, currency, timezone, tax_rate_percent, is_active, created_at, updated_at'
    )
    .eq('id', restaurantId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!restaurant) {
    throw new AppError(
      'You do not have active access to the requested restaurant',
      403,
      'RESTAURANT_ACCESS_DENIED'
    );
  }

  if (restaurant.is_active !== true) {
    throw new AppError(
      'The requested restaurant is currently inactive',
      403,
      'RESTAURANT_INACTIVE'
    );
  }

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      slug: restaurant.slug,
      description: restaurant.description ?? null,
      contactEmail: restaurant.contact_email ?? null,
      contactPhone: restaurant.contact_phone ?? null,
      address: {
        line1: restaurant.address_line1 ?? null,
        city: restaurant.address_city ?? null,
        state: restaurant.address_state ?? null,
        postalCode: restaurant.address_postal_code ?? null,
        country: restaurant.address_country ?? null,
      },
      currency: restaurant.currency,
      timezone: restaurant.timezone,
      taxRatePercent: Number(restaurant.tax_rate_percent ?? 0),
      isActive: Boolean(restaurant.is_active),
      createdAt: restaurant.created_at ?? null,
      updatedAt: restaurant.updated_at ?? null,
    },
    membership: {
      id: membership.id,
      restaurantId: membership.restaurant_id,
      role: membership.role,
      isActive: Boolean(membership.is_active),
    },
    operationalStatus: restaurant.is_active ? 'active' : 'inactive',
  };
};
