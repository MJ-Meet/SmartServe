import { AppError } from '../utils/AppError.js';

const mapRestaurant = (row) => {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? null,
    contactEmail: row.contact_email ?? null,
    contactPhone: row.contact_phone ?? null,
    address: {
      line1: row.address_line1 ?? null,
      city: row.address_city ?? null,
      state: row.address_state ?? null,
      postalCode: row.address_postal_code ?? null,
      country: row.address_country ?? null,
    },
    currency: row.currency,
    timezone: row.timezone,
    taxRatePercent: Number(row.tax_rate_percent ?? 0),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at ?? null,
  };
};

const mapProfile = (row) => {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone ?? null,
    email: row.email ?? null,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at ?? null,
  };
};

const mapMembership = (row) => {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    userId: row.user_id,
    role: row.role,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at ?? null,
  };
};

/**
 * Executes atomic, quota-enforced, idempotent restaurant onboarding through the
 * hardened PostgreSQL `public.onboard_restaurant_owner` RPC using the caller's
 * per-request user-scoped Supabase client (req.supabase).
 *
 * Never issues separate multi-table inserts or uses privileged service-role keys.
 */
export const onboardRestaurant = async ({ authUser, supabase, payload }) => {
  if (!authUser?.id) {
    throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  }

  if (!authUser.email_confirmed_at) {
    throw new AppError(
      'Please confirm your email address before creating a restaurant.',
      403,
      'UNCONFIRMED_EMAIL'
    );
  }

  const rpcParams = {
    p_request_id: payload.requestId,
    p_full_name: payload.ownerFullName,
    p_restaurant_name: payload.restaurantName,
    p_slug: payload.slug,
    p_phone: payload.ownerPhone,
    p_description: payload.description,
    p_contact_email: payload.contactEmail,
    p_contact_phone: payload.contactPhone,
    p_address_line1: payload.addressLine1,
    p_address_city: payload.addressCity,
    p_address_state: payload.addressState,
    p_address_postal_code: payload.addressPostalCode,
    p_address_country: payload.addressCountry,
    p_currency: payload.currency,
    p_timezone: payload.timezone,
    p_tax_rate_percent: payload.taxRatePercent,
  };

  let rpcResult;
  try {
    rpcResult = await supabase.rpc('onboard_restaurant_owner', rpcParams);
  } catch (networkErr) {
    const err = new AppError(
      'SmartServe is temporarily unable to reach the database. You can safely retry your request.',
      503,
      'SERVICE_UNAVAILABLE'
    );
    err.cause = networkErr;
    throw err;
  }

  const { data, error } = rpcResult;

  if (error) {
    const pgCode = typeof error.code === 'string' ? error.code : '';
    if (
      pgCode.startsWith('08') ||
      pgCode === '57P01' ||
      pgCode === '57P02' ||
      pgCode === '57P03' ||
      pgCode === '53300'
    ) {
      throw new AppError(
        'SmartServe is temporarily unable to reach the database. You can safely retry your request.',
        503,
        'SERVICE_UNAVAILABLE'
      );
    }
    throw error;
  }

  if (!data || typeof data !== 'object' || !data.restaurant?.id || !data.membership?.id) {
    throw new AppError(
      'Restaurant onboarding returned an incomplete server response',
      502,
      'UPSTREAM_INVALID_RESPONSE'
    );
  }

  return {
    restaurant: mapRestaurant(data.restaurant),
    profile: mapProfile(data.profile),
    membership: mapMembership(data.membership),
    idempotentReplay: Boolean(data.idempotentReplay),
    requestId: data.requestId || payload.requestId,
    quota: data.quota
      ? {
          lifetimeUsed: Number(data.quota.lifetimeUsed ?? 0),
          lifetimeLimit: Number(data.quota.lifetimeLimit ?? 3),
          rollingUsed: Number(data.quota.rollingUsed ?? 0),
          rollingLimit: Number(data.quota.rollingLimit ?? 2),
          windowSeconds: Number(data.quota.windowSeconds ?? 86400),
        }
      : null,
  };
};

/**
 * Authenticated read-only lookup of a prior onboarding request_id for the
 * calling user ONLY (derived from auth.uid() inside PostgreSQL).
 *
 * Note: `status === 'not_found'` means no committed record was found; it does
 * not prove that a concurrent transaction is not still in flight.
 */
export const getOnboardingRequestStatus = async ({ authUser, supabase, requestId }) => {
  if (!authUser?.id) {
    throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  }

  if (!authUser.email_confirmed_at) {
    throw new AppError(
      'Please confirm your email address before checking onboarding status.',
      403,
      'UNCONFIRMED_EMAIL'
    );
  }

  let rpcResult;
  try {
    rpcResult = await supabase.rpc('get_onboarding_request_status', {
      p_request_id: requestId,
    });
  } catch (networkErr) {
    const err = new AppError(
      'SmartServe is temporarily unable to verify request status. Please try again.',
      503,
      'SERVICE_UNAVAILABLE'
    );
    err.cause = networkErr;
    throw err;
  }

  const { data, error } = rpcResult;
  if (error) {
    const pgCode = typeof error.code === 'string' ? error.code : '';
    if (
      pgCode.startsWith('08') ||
      pgCode === '57P01' ||
      pgCode === '57P02' ||
      pgCode === '57P03' ||
      pgCode === '53300'
    ) {
      throw new AppError(
        'SmartServe is temporarily unable to verify request status. Please try again.',
        503,
        'SERVICE_UNAVAILABLE'
      );
    }
    throw error;
  }

  if (!data || typeof data !== 'object' || typeof data.status !== 'string') {
    throw new AppError(
      'Onboarding status check returned an incomplete response',
      502,
      'UPSTREAM_INVALID_RESPONSE'
    );
  }

  return data;
};
