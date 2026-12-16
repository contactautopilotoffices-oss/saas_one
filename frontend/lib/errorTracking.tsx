/**
 * Automatic Error Tracking System
 * Captures UI errors, API errors, and user feedback automatically
 */

import { createClient } from '@/frontend/utils/supabase/client';

interface ErrorContext {
  userId?: string;
  propertyId?: string;
  organizationId?: string;
  page?: string;
  component?: string;
}

interface ErrorPayload {
  category: 'ui_error' | 'api_error' | 'db_error' | 'performance' | 'ux_friction';
  severity: 'low' | 'medium' | 'high' | 'critical';
  source: 'frontend';
  error_message: string;
  error_code?: string;
  stack_trace?: string;
  page_url?: string;
  page_route?: string;
  component_name?: string;
  user_agent?: string;
  browser?: string;
  os?: string;
  device?: string;
  screen_size?: string;
  user_id?: string;
  property_id?: string;
  organization_id?: string;
  occurred_at: string;
}

interface UserFeedbackPayload {
  category: 'user_feedback';
  severity: 'medium';
  source: 'frontend';
  error_message: string;
  user_description: string;
  user_screenshot_url?: string;
  page_url?: string;
  page_route?: string;
  user_agent?: string;
  browser?: string;
  os?: string;
  device?: string;
  screen_size?: string;
  user_id?: string;
  property_id?: string;
  organization_id?: string;
  occurred_at: string;
}

// Parse user agent for browser/OS info
function parseUserAgent(ua: string): { browser: string; os: string; device: string } {
  const isMobile = /mobile|android|iphone|ipad/i.test(ua);
  const browser = ua.includes('Chrome') ? 'Chrome' :
                  ua.includes('Firefox') ? 'Firefox' :
                  ua.includes('Safari') ? 'Safari' : 'Other';
  const os = ua.includes('Windows') ? 'Windows' :
             ua.includes('Mac') ? 'macOS' :
             ua.includes('Android') ? 'Android' :
             ua.includes('iOS') ? 'iOS' : 'Other';
  const device = isMobile ? 'Mobile' : 'Desktop';
  return { browser, os, device };
}

// Client-side rate limiting state
const LOG_LIMIT_PER_MINUTE = 10;
const LOG_WINDOW_MS = 60 * 1000;
let logTimestamps: number[] = [];
const ISSUE_LOG_PATH = '/api/internal/issue-logs';
const COOLDOWN_KEY = 'issue-log-retry-at';
let retryAt = 0;
let pendingReport = Promise.resolve(false);

function coolingDown() {
  try { retryAt = Math.max(retryAt, Number(localStorage.getItem(COOLDOWN_KEY)) || 0); } catch { /* Storage may be disabled. */ }
  return Date.now() < retryAt;
}

const recentlyLoggedErrors = new Set<string>();

// Outage brake. Every report is written to the same database the app runs on, so while that database is struggling, each
// failed or slow request used to add another write to it (issue-log calls rose ~6x in the 16 Dec 10:30 IST incident).
// After 3 server failures or slow responses within a minute, or when a report itself fails, automatic reports pause for
// 5 minutes in every tab of this browser. The first reports of an incident still get through; manual feedback is never paused.
const TROUBLE_LIMIT = 3;
const TROUBLE_PAUSE_MS = 5 * 60 * 1000;
const PAUSE_KEY = 'issue-log-paused-until';
let troubleTimes: number[] = [];
let pausedUntil = 0;

function pauseReports() {
  pausedUntil = Math.max(pausedUntil, Date.now() + TROUBLE_PAUSE_MS);
  try { localStorage.setItem(PAUSE_KEY, String(pausedUntil)); } catch { /* Keep the in-memory pause. */ }
}

function reportsPaused() {
  try { pausedUntil = Math.max(pausedUntil, Number(localStorage.getItem(PAUSE_KEY)) || 0); } catch { /* Storage may be disabled. */ }
  return Date.now() < pausedUntil;
}

/** Call for each failed (5xx / network) or slow request seen by this tab. */
function noteTrouble() {
  const now = Date.now();
  troubleTimes = troubleTimes.filter(t => now - t < LOG_WINDOW_MS);
  troubleTimes.push(now);
  if (troubleTimes.length >= TROUBLE_LIMIT) pauseReports();
}

// Send error to backend (silent - no user impact)
async function captureError(payload: ErrorPayload | UserFeedbackPayload) {
  try {
    const now = Date.now();

    // 1. Sliding Window Rate Limiting (Max 10 requests per 60 seconds per browser window)
    logTimestamps = logTimestamps.filter((t) => now - t < LOG_WINDOW_MS);
    const manual = payload.category === 'user_feedback';
    if (coolingDown() || (!manual && reportsPaused()) || logTimestamps.length >= LOG_LIMIT_PER_MINUTE) {
      // Throttle limit reached - suppress further logs locally to prevent Vercel spikes
      return false;
    }

    // 2. Client-side Deduplication (Suppress identical error message on same route within 10s)
    const pageRoute = typeof window !== 'undefined' ? window.location.pathname : '';
    const dedupeKey = `${payload.category}:${pageRoute}:${payload.error_message.slice(0, 100)}`;
    if (recentlyLoggedErrors.has(dedupeKey)) {
      return false;
    }
    recentlyLoggedErrors.add(dedupeKey);
    setTimeout(() => recentlyLoggedErrors.delete(dedupeKey), 10000);

    logTimestamps.push(now);

    // Get current page context
    if (typeof window !== 'undefined') {
      payload.page_url = window.location.href;
      payload.page_route = window.location.pathname;
      const { browser, os, device } = parseUserAgent(navigator.userAgent);
      payload.user_agent = navigator.userAgent;
      payload.browser = browser;
      payload.os = os;
      payload.device = device;
      payload.screen_size = `${window.screen.width}x${window.screen.height}`;
    }

    // Serialize reports so a burst observes the first 429 before sending the next report.
    pendingReport = pendingReport.then(async () => {
      if (coolingDown() || (!manual && reportsPaused())) return false;
      if (!payload.user_id) {
        const { data: { session } } = await createClient().auth.getSession();
        payload.user_id = session?.user.id;
      }
      const response = await fetch(ISSUE_LOG_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (response.status >= 500) pauseReports(); // the report itself failed: the database is struggling
      if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After'));
        retryAt = Date.now() + (seconds > 0 && Number.isFinite(seconds) ? seconds * 1000 : LOG_WINDOW_MS);
        try { localStorage.setItem(COOLDOWN_KEY, String(retryAt)); } catch { /* Keep the in-memory cooldown. */ }
      }
      return response.ok;
    }).catch(() => { pauseReports(); return false; });
    return pendingReport;
  } catch {
    return false;
  }
}

// ============================================================
// 1. GLOBAL ERROR HANDLERS (Run once on app init)
// ============================================================

export function initErrorTracking(context: ErrorContext = {}) {
  if (typeof window === 'undefined') return;

  // Store context for all errors
  (window as any).__errorContext = context;

  // Capture unhandled promise rejections
  window.addEventListener('unhandledrejection', (event) => {
    const error = event.reason;
    if (error instanceof Error) {
      captureError({
        category: 'api_error',
        severity: 'high',
        source: 'frontend',
        error_message: error.message,
        stack_trace: error.stack,
        occurred_at: new Date().toISOString(),
        ...context,
      });
    }
  });

  // Capture uncaught errors
  window.addEventListener('error', (event) => {
    captureError({
      category: 'ui_error',
      severity: 'high',
      source: 'frontend',
      error_message: event.message,
      stack_trace: event.error?.stack,
      occurred_at: new Date().toISOString(),
      ...context,
    });
  });
}

// ============================================================
// 2. API RESPONSE INTERCEPTOR (Automatic API error capture)
// ============================================================

export function setupApiInterceptor() {
  if (typeof window === 'undefined') return;

  const originalFetch = window.fetch;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlString = input instanceof Request ? input.url : String(input);
    if (urlString.includes(ISSUE_LOG_PATH)) return originalFetch(input, init);
    const startTime = Date.now();

    try {
      const response = await originalFetch(input, init);
      const duration = Date.now() - startTime;

      // Capture API errors (4xx, 5xx) - Ignore 400 validation/credentials errors & issue tracker itself to prevent loops
      if (!response.ok && response.status !== 400 && response.status !== 401) {
        let errorBody: { error?: string } = {};
        try {
          errorBody = await response.clone().json();
        } catch {}

        if (response.status >= 500) noteTrouble();

        // Determine severity
        let severity: 'low' | 'medium' | 'high' | 'critical' = 'medium';
        if (response.status >= 500) severity = 'high';
        if (response.status >= 500 && response.statusText?.includes('timeout')) {
          severity = 'critical';
        }

        captureError({
          category: 'api_error',
          severity,
          source: 'frontend',
          error_message: errorBody?.error || `HTTP ${response.status}: ${response.statusText}`,
          error_code: String(response.status),
          request_url: input instanceof Request ? input.url : String(input),
          request_method: init?.method || 'GET',
          request_body: init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
          occurred_at: new Date().toISOString(),
          ...(window as any).__errorContext,
        });
      }

      // Capture slow API responses (>3 seconds)
      if (duration > 3000) {
        noteTrouble();
        captureError({
          category: 'performance',
          severity: 'medium',
          source: 'frontend',
          error_message: `Slow API response: ${duration}ms`,
          request_url: input instanceof Request ? input.url : String(input),
          request_method: init?.method || 'GET',
          occurred_at: new Date().toISOString(),
          ...(window as any).__errorContext,
        });
      }

      return response;
    } catch (error: any) {
      // A cancelled request is expected when a component unmounts.
      if (error?.name !== 'AbortError') {
        noteTrouble();
        captureError({
          category: 'api_error',
          severity: 'high',
          source: 'frontend',
          error_message: error.message || 'Network error',
          request_url: urlString,
          request_method: init?.method || 'GET',
          occurred_at: new Date().toISOString(),
          ...(window as any).__errorContext,
        });
      }
      throw error;
    }
  };
}

// ============================================================
// 3. REACT ERROR BOUNDARY (Component crash capture)
// ============================================================

import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode; fallback?: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    const componentStack = errorInfo.componentStack?.split('\n')[1]?.trim() || 'Unknown';

    captureError({
      category: 'ui_error',
      severity: 'critical',
      source: 'frontend',
      error_message: error.message,
      stack_trace: errorInfo.componentStack,
      component_name: componentStack,
      occurred_at: new Date().toISOString(),
      ...(window as any).__errorContext,
    });
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div className="flex flex-col items-center justify-center p-8 text-center">
          <div className="text-4xl mb-4">⚠️</div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">Something went wrong</h2>
          <p className="text-gray-600 mb-4">We're working on fixing this issue.</p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
          >
            Reload Page
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

// ============================================================
// 4. PERFORMANCE MONITORING
// ============================================================

export function initPerformanceMonitoring() {
  if (typeof window === 'undefined' || !('PerformanceObserver' in window)) return;

  // Monitor slow page loads
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.entryType === 'navigation') {
        const nav = entry as PerformanceNavigationTiming;
        const loadTime = nav.loadEventEnd - nav.requestStart;

        if (loadTime > 5000) {
          captureError({
            category: 'performance',
            severity: 'medium',
            source: 'frontend',
            error_message: `Slow page load: ${Math.round(loadTime)}ms`,
            page_url: window.location.href,
            page_route: window.location.pathname,
            occurred_at: new Date().toISOString(),
            ...(window as any).__errorContext,
          });
        }
      }
    }
  });

  try {
    observer.observe({ entryTypes: ['navigation'] });
  } catch {
    // Silent fail
  }
}

// ============================================================
// 5. USER FEEDBACK (Manual issue report)
// ============================================================

export async function submitUserFeedback(
  description: string,
  screenshotUrl?: string
): Promise<boolean> {
  try {
    return await captureError({
      category: 'user_feedback',
      severity: 'medium',
      source: 'frontend',
      error_message: 'User reported issue',
      user_description: description,
      user_screenshot_url: screenshotUrl,
      page_url: typeof window !== 'undefined' ? window.location.href : undefined,
      page_route: typeof window !== 'undefined' ? window.location.pathname : undefined,
      occurred_at: new Date().toISOString(),
      ...(window as any).__errorContext,
    });
  } catch {
    return false;
  }
}

// ============================================================
// 6. INITIALIZE ALL TRACKING
// ============================================================

let initialized = false;
export function initIssueTracking(context: ErrorContext = {}) {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;
  initErrorTracking(context);
  setupApiInterceptor();
  initPerformanceMonitoring();
}
