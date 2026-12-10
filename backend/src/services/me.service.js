/**
 * Resolves the authenticated caller's SmartServe identity state using their
 * per-request user-scoped Supabase client (strictly respecting PostgreSQL RLS).
 *
 * Explicitly distinguishes:
 *  - profile_missing: Supabase Auth session is valid, no public.profiles row yet
 *  - profile_deactivated: public.profiles exists with is_active = false
 *  - active_no_restaurants: active profile, zero active restaurant memberships
 *  - active_with_restaurants: active profile with >= 1 active restaurant membership
 */
export const getAuthenticatedIdentity = async ({ authUser, supabase }) => {
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, full_name, phone, is_active, last_login_at, created_at, updated_at')
    .eq('id', authUser.id)
    .maybeSingle();

  if (profileError) {
    throw profileError;
  }

  let memberships = [];
  if (profile?.is_active === true) {
    const { data: membershipRows, error: membershipError } = await supabase
      .from('restaurant_members')
      .select(
        'id, restaurant_id, role, is_active, created_at, restaurants:restaurant_id (id, name, slug, is_active)'
      )
      .eq('user_id', authUser.id)
      .eq('is_active', true);

    if (membershipError) {
      throw membershipError;
    }

    memberships = (membershipRows || []).map((row) => ({
      id: row.id,
      restaurantId: row.restaurant_id,
      role: row.role,
      isActive: row.is_active,
      createdAt: row.created_at,
      restaurant: row.restaurants
        ? {
            id: row.restaurants.id,
            name: row.restaurants.name,
            slug: row.restaurants.slug,
            isActive: row.restaurants.is_active,
          }
        : null,
    }));
  }

  let accountStatus = 'profile_missing';
  if (profile) {
    if (profile.is_active !== true) {
      accountStatus = 'profile_deactivated';
    } else if (memberships.length > 0) {
      accountStatus = 'active_with_restaurants';
    } else {
      accountStatus = 'active_no_restaurants';
    }
  }

  return {
    authUser: {
      id: authUser.id,
      email: authUser.email || null,
      emailConfirmed: Boolean(authUser.email_confirmed_at),
    },
    accountStatus,
    profile: profile
      ? {
          id: profile.id,
          fullName: profile.full_name,
          phone: profile.phone,
          isActive: profile.is_active,
          lastLoginAt: profile.last_login_at,
          createdAt: profile.created_at,
        }
      : null,
    memberships,
  };
};
