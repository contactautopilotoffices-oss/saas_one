'use client';

import React, { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { createClient } from '@/frontend/utils/supabase/client';
import { disconnectBrowserPush, withPushRegistrationLock } from '@/frontend/lib/push-registration';
import { User, Session } from '@supabase/supabase-js';

// Cached membership data structure
interface UserMembership {
    org_id: string | null;
    organization_id?: string | null;
    org_name: string | null;
    org_role: string | null;
    is_master_admin: boolean;
    onboarding_completed: boolean;
    is_approved: boolean;
    approval_status: string;
    approved_by: string | null;
    approved_at: string | null;
    error?: boolean;
    all_org_memberships: {
        org_id: string;
        role: string;
    }[];
    properties: {
        id: string;
        name: string;
        code: string;
        role: string;
        organization_id: string | null;
    }[];
}

interface AuthContextType {
    user: User | null;
    session: Session | null;
    isLoading: boolean;
    membership: UserMembership | null;
    isMembershipLoading: boolean;
    // Auth actions
    signIn: (email: string, password: string) => Promise<any>;
    signUp: (email: string, password: string, fullName: string) => Promise<any>;
    sendOtp: (email: string) => Promise<any>;
    verifyOtp: (email: string, token: string) => Promise<any>;
    signInWithGoogle: (propertyCode?: string, redirectPath?: string) => Promise<void>;
    signInWithApple: (propertyCode?: string, redirectPath?: string) => Promise<void>;
    signInWithZoho: (propertyCode?: string, redirectPath?: string) => void;
    signOut: () => Promise<void>;
    resetPassword: (email: string) => Promise<void>;
    // Cache helpers
    refreshMembership: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// In-memory cache to prevent duplicate fetches across components
const membershipCache = new Map<string, { data: UserMembership; timestamp: number }>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Owner 2026-12-16 ("server failed to respond", log-outs): when the database is busy the membership read can time out,
 * and the app used to send the user to /login?error=auth_failed. The last membership that loaded on this device is
 * kept (per user, at most LAST_GOOD_MAX_AGE old) and used when a fresh read fails, with a quiet retry afterwards.
 * Access is still checked on the server for every request; this only keeps the screens open. Cleared on sign-out.
 */
const LAST_GOOD_PREFIX = 'saas_membership_last_good:';
const LAST_GOOD_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MEMBERSHIP_TIMEOUT_MS = 12_000;
const MEMBERSHIP_ATTEMPTS = 2;
const BACKGROUND_RETRY_MS = 30_000;

function readLastGood(userId: string): UserMembership | null {
    try {
        const raw = typeof window !== 'undefined' ? window.localStorage.getItem(LAST_GOOD_PREFIX + userId) : null;
        if (!raw) return null;
        const saved = JSON.parse(raw) as { data: UserMembership; at: number };
        return saved?.data && Date.now() - saved.at < LAST_GOOD_MAX_AGE && !saved.data.error ? saved.data : null;
    } catch {
        return null;
    }
}

function saveLastGood(userId: string, data: UserMembership) {
    try {
        if (typeof window !== 'undefined') window.localStorage.setItem(LAST_GOOD_PREFIX + userId, JSON.stringify({ data, at: Date.now() }));
    } catch { /* storage full or blocked: nothing to keep */ }
}

function clearLastGood() {
    try {
        if (typeof window === 'undefined') return;
        for (const key of Object.keys(window.localStorage)) if (key.startsWith(LAST_GOOD_PREFIX)) window.localStorage.removeItem(key);
    } catch { /* nothing to clear */ }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [session, setSession] = useState<Session | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [membership, setMembership] = useState<UserMembership | null>(null);
    const [isMembershipLoading, setIsMembershipLoading] = useState(false);
    const fetchingRef = useRef(false); // Prevent duplicate fetches
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const fetchMembershipRef = useRef<((userId: string) => Promise<void>) | null>(null);

    // Memoize supabase client to prevent recreation
    const supabase = useMemo(() => createClient(), []);

    // Fetch membership data ONCE after login with caching
    const fetchMembership = useCallback(async (userId: string) => {
        // Prevent duplicate parallel fetches
        if (fetchingRef.current) return;

        // Check cache first
        const cached = membershipCache.get(userId);
        if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
            setMembership(cached.data);
            return;
        }

        fetchingRef.current = true;
        setIsMembershipLoading(true);

        try {
            // Parallelize membership and profile fetches with a hard timeout per attempt
            // to prevent the "Verifying access..." hang if Supabase is slow or unresponsive.
            const readOnce = () => Promise.all([
                supabase
                    .from('organization_memberships')
                    .select(`
                        role,
                        organization:organizations (
                            id,
                            name
                        )
                    `)
                    .eq('user_id', userId)
                    .or('is_active.is.null,is_active.eq.true')
                    .then(res => { if (res.error) throw res.error; return res.data; }),
                supabase
                    .from('property_memberships')
                    .select(`
                        role,
                        property:properties (
                            id,
                            name,
                            code,
                            organization_id
                        )
                    `)
                    .eq('user_id', userId)
                    .or('is_active.is.null,is_active.eq.true')
                    .then(res => { if (res.error) throw res.error; return res.data; }),
                supabase
                    .from('users')
                    .select('is_master_admin, onboarding_completed, is_approved, approval_status, approved_by, approved_at')
                    .eq('id', userId)
                    .maybeSingle()
                    .then(res => { if (res.error) throw res.error; return res.data; })
            ]);
            const withTimeout = <T,>(work: Promise<T>) => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Membership fetch timeout')), MEMBERSHIP_TIMEOUT_MS); });
                return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
            };
            // Owner 2026-12-16: one slow answer is tried again before anything else happens.
            let result: Awaited<ReturnType<typeof readOnce>> | undefined;
            for (let attempt = 1; ; attempt += 1) {
                try {
                    result = await withTimeout(readOnce());
                    break;
                } catch (error) {
                    if (attempt >= MEMBERSHIP_ATTEMPTS) throw error;
                    await new Promise(resolve => setTimeout(resolve, 1500));
                }
            }

            const [orgData, propData, profileData] = result as any;

            // Sort orgs to pick the "best" one for the primary context (aligned with useAppSession & login priority)
            const priority: Record<string, number> = { 'org_super_admin': 0, 'ops_super_admin': 1, 'org_admin': 2, 'tech': 2, 'it': 2, 'design': 2, 'legal': 2, 'owner': 3, 'accounts': 4 };
            const sortedOrgs = [...(orgData || [])].sort((a, b) => {
                const aP = priority[(a.role || '').toLowerCase()] ?? 10;
                const bP = priority[(b.role || '').toLowerCase()] ?? 10;
                return aP - bP;
            });

            const primaryOrg = sortedOrgs[0];

            const approvedFlag = !!profileData?.is_master_admin || profileData?.is_approved === true || profileData?.approval_status === 'approved';

            const hasActiveMemberships = (orgData && orgData.length > 0) || (propData && propData.length > 0);
            const onboardingCompleted = !!profileData?.is_master_admin || !!profileData?.onboarding_completed || hasActiveMemberships;

            // Self-heal: If user has active memberships but onboarding_completed is false/null in DB, fix it
            if (hasActiveMemberships && !profileData?.onboarding_completed) {
                supabase.from('users').update({ onboarding_completed: true }).eq('id', userId).then(({ error }) => {
                    if (error) console.warn('Self-healing onboarding_completed error:', error.message);
                });
            }

            const membershipData: UserMembership = {
                org_id: (primaryOrg?.organization as any)?.id || null,
                org_name: (primaryOrg?.organization as any)?.name || null,
                org_role: primaryOrg?.role || null,
                is_master_admin: !!profileData?.is_master_admin,
                onboarding_completed: onboardingCompleted,
                is_approved: approvedFlag,
                approval_status: profileData?.approval_status || (approvedFlag ? 'approved' : 'pending'),
                approved_by: profileData?.approved_by || null,
                approved_at: profileData?.approved_at || null,
                // Include all org memberships for access checks in layouts
                all_org_memberships: (orgData as any[])?.map((m: any) => ({
                    org_id: (m.organization as any)?.id,
                    role: m.role
                })) || [],
                properties: propData?.map((p: any) => ({
                    id: p.property?.id,
                    name: p.property?.name,
                    code: p.property?.code,
                    role: p.role,
                    organization_id: p.property?.organization_id
                })).filter((p: any) => p.id) || []
            };

            // Sync active org ID cookie for middleware rewrite support
            if (membershipData.org_id && typeof document !== 'undefined') {
                document.cookie = `saas_org_id=${membershipData.org_id}; path=/; max-age=2592000; SameSite=Lax`;
            }

            // Cache the result
            membershipCache.set(userId, { data: membershipData, timestamp: Date.now() });
            saveLastGood(userId, membershipData);
            setMembership(membershipData);

            // Self-heal: ensure user.user_metadata has organization_id and role
            if (membershipData.org_id && (!user?.user_metadata?.organization_id || !user?.user_metadata?.role)) {
                supabase.auth.updateUser({
                    data: {
                        organization_id: membershipData.org_id,
                        role: membershipData.org_role || 'staff',
                        property_id: membershipData.properties?.[0]?.id,
                        property_role: membershipData.properties?.[0]?.role
                    }
                }).catch(e => console.warn('Self-healing user_metadata error:', e));
            }
        } catch (err) {
            console.error('Membership fetch error:', err);
            // Owner 2026-12-16: a busy database must not sign the user out. Use the last membership that loaded on this
            // device (memory first, then this browser) and quietly try again; the error flag only when there is none.
            const lastGood = membershipCache.get(userId)?.data ?? readLastGood(userId);
            if (lastGood) {
                setMembership(lastGood);
                if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
                retryTimerRef.current = setTimeout(() => {
                    retryTimerRef.current = null;
                    membershipCache.delete(userId);
                    void fetchMembershipRef.current?.(userId);
                }, BACKGROUND_RETRY_MS);
                return;
            }
            // On error, set membership with error flag so consumers know it failed
            setMembership({
                org_id: null,
                org_name: null,
                org_role: null,
                is_master_admin: false,
                onboarding_completed: false,
                is_approved: false,
                approval_status: 'pending',
                approved_by: null,
                approved_at: null,
                all_org_memberships: [],
                properties: [],
                error: true
            });
        } finally {
            fetchingRef.current = false;
            setIsMembershipLoading(false);
        }
    }, [supabase]);
    fetchMembershipRef.current = fetchMembership;

    const refreshMembership = useCallback(async () => {
        if (user?.id) {
            membershipCache.delete(user.id); // Clear cache
            await fetchMembership(user.id);
        }
    }, [user?.id, fetchMembership]);

    useEffect(() => {
        // Get initial session ONCE
        supabase.auth.getSession().then(({ data: { session } }) => {
            setSession(session);
            setUser(session?.user ?? null);
            setIsLoading(false); // ✅ Non-blocking: Show UI while data fetches in background
            // Signal to the hydration watchdog that React mounted successfully.
            // This prevents the watchdog in layout.tsx from force-reloading on slow connections.
            if (typeof window !== 'undefined') {
                (window as any).HYDRATED = true;
            }
            if (session?.user) {
                fetchMembership(session.user.id);
            }
        });

        // Subscribe to auth changes
        const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
            setSession(session);
            setUser(session?.user ?? null);

            if (session?.user && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED')) {
                // Do not await here if we just want to kick it off, async is fine
                fetchMembership(session.user.id);
            } else if (event === 'SIGNED_OUT') {
                setMembership(null);
                if (user?.id) membershipCache.delete(user.id);
                clearLastGood();
                if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
            }

            setIsLoading(false);
        });

        return () => subscription.unsubscribe();
    }, [supabase, fetchMembership]);

    const signIn = useCallback(async (email: string, password: string) => {
        let sessionData;

        try {
            const response = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password }),
            });

            let result: any = {};
            try {
                result = await response.json();
            } catch {
                result = {};
            }

            // If server route is unreachable (503 / fetch failed), fall back to client-side login
            if (response.status === 503 || (result.error && result.error.toLowerCase().includes('unable to reach'))) {
                const { data, error } = await supabase.auth.signInWithPassword({ email, password });
                if (error) throw new Error(error.message);
                sessionData = data.session;
            } else if (!response.ok) {
                throw new Error(result.error || 'Login failed');
            }
        } catch (fetchError: any) {
            // Network error hitting the API route itself — fall back to direct client login
            if (fetchError.message === 'Failed to fetch' || fetchError.message?.includes('fetch')) {
                const { data, error } = await supabase.auth.signInWithPassword({ email, password });
                if (error) throw new Error(error.message);
                sessionData = data.session;
            } else {
                throw fetchError;
            }
        }

        // Sync session to browser client
        if (!sessionData) {
            const { data, error } = await supabase.auth.getSession();
            if (error) throw error;
            sessionData = data.session;
        }

        // Manually update local state to trigger immediate UI response
        if (sessionData) {
            setSession(sessionData);
            setUser(sessionData.user);
            membershipCache.delete(sessionData.user.id); // Always fetch fresh membership on sign-in
            await fetchMembership(sessionData.user.id);
        }

        return {
            data: {
                user: sessionData?.user || null,
                session: sessionData
            },
            error: null
        };
    }, [supabase, fetchMembership]);

    const signInWithGoogle = useCallback(async (propertyCode?: string, redirectPath?: string) => {
        const url = new URL(`${window.location.origin}/api/auth/callback`);
        if (redirectPath) {
            url.searchParams.set('redirect', redirectPath);
        }

        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: url.toString(),
                queryParams: propertyCode ? { state: propertyCode } : {}
            }
        });
        if (error) throw error;
    }, [supabase]);

    const signInWithApple = useCallback(async (propertyCode?: string, redirectPath?: string) => {
        const url = new URL(`${window.location.origin}/api/auth/callback`);
        if (redirectPath) {
            url.searchParams.set('redirect', redirectPath);
        }

        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'apple',
            options: {
                redirectTo: url.toString(),
                queryParams: propertyCode ? { state: propertyCode } : {}
            }
        });
        if (error) throw error;
    }, [supabase]);

    const signUp = useCallback(async (email: string, password: string, fullName: string) => {
        const response = await fetch('/api/auth/signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password, fullName }),
        });

        if (!response.ok) {
            const errResult = await response.json().catch(() => ({ error: 'Signup failed' }));
            throw new Error(errResult.error || 'Signup failed');
        }
        const result = await response.json();

        // Sync session to browser client
        const newSession = result.data?.session;
        if (newSession) {
            await supabase.auth.setSession(newSession);
            setSession(newSession);
            setUser(newSession.user);
            fetchMembership(newSession.user.id).catch(() => {});
        } else {
            const { data: sessionData } = await supabase.auth.getSession();
            if (sessionData?.session) {
                setSession(sessionData.session);
                setUser(sessionData.session.user);
                fetchMembership(sessionData.session.user.id).catch(() => {});
            }
        }

        return {
            user: newSession?.user || result.data?.user || null,
            session: newSession || result.data?.session || null
        };
    }, [supabase, fetchMembership]);

    const signOut = useCallback(async () => {
        try{for(const key of Object.keys(sessionStorage)) if(key.startsWith("recruitment-draft:")) sessionStorage.removeItem(key);}catch{}
        if (user?.id) membershipCache.delete(user.id);
        clearLastGood();
        if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
        
        // 🚀 Optimistic Update: Clear local state immediately for instant UI response
        setMembership(null);
        setSession(null);
        setUser(null);

        // Clear auto-sign in credentials on explicit logout as requested.
        try { localStorage.removeItem('rememberedEmail'); } catch {}
        try { localStorage.removeItem('rememberedPassword'); } catch {}
        try { sessionStorage.setItem('justLoggedOut', 'true'); } catch {}

        // Clear all data cache for security
        try {
            Object.keys(localStorage)
                .filter(k => k.startsWith('cache:'))
                .forEach(k => {
                    try { localStorage.removeItem(k); } catch {}
                });
        } catch {}

        await withPushRegistrationLock(async () => {
            try {
                await disconnectBrowserPush(user?.id);
            } finally {
                await supabase.auth.signOut();
            }
        });
    }, [supabase, user?.id]);

    const resetPassword = useCallback(async (email: string) => {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
            redirectTo: `${window.location.origin}/api/auth/callback?next=${encodeURIComponent('/reset-password')}`,
        });
        if (error) throw error;
    }, [supabase]);

    const signInWithZoho = useCallback((propertyCode?: string, redirectPath?: string) => {
        const url = new URL('/api/auth/zoho', window.location.origin);
        if (redirectPath) url.searchParams.set('redirect', redirectPath);
        if (propertyCode) url.searchParams.set('propertyCode', propertyCode);
        window.location.href = url.toString();
    }, []);

    const sendOtp = useCallback(async (email: string) => {
        const { data, error } = await supabase.auth.signInWithOtp({
            email,
            options: {
                shouldCreateUser: true,
            },
        });
        if (error) throw new Error(error.message);
        return data;
    }, [supabase]);

    const verifyOtp = useCallback(async (email: string, token: string) => {
        const { data, error } = await supabase.auth.verifyOtp({
            email,
            token,
            type: 'email',
        });
        if (error) throw new Error(error.message);

        if (data?.session) {
            setSession(data.session);
            setUser(data.session.user);
            membershipCache.delete(data.session.user.id);
            await fetchMembership(data.session.user.id);
        }

        return data;
    }, [supabase, fetchMembership]);

    // Memoize the context value to prevent unnecessary re-renders
    const value = useMemo(() => ({
        user,
        session,
        isLoading,
        membership,
        isMembershipLoading,
        signIn,
        signUp,
        sendOtp,
        verifyOtp,
        signInWithGoogle,
        signInWithApple,
        signInWithZoho,
        signOut,
        resetPassword,
        refreshMembership
    }), [user, session, isLoading, membership, isMembershipLoading, signIn, signUp, sendOtp, verifyOtp, signInWithGoogle, signInWithApple, signInWithZoho, signOut, resetPassword, refreshMembership]);

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
