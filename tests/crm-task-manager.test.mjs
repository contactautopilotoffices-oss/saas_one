import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function loadComponent(path, imports) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    });
    const loaded = { exports: {} };
    new Function('module', 'exports', 'require', outputText)(
        loaded, loaded.exports, name => imports[name] ?? require(name),
    );
    return loaded.exports.default;
}

test('CRM Task Manager opens before CRM tours for eligible members only', () => {
    let pathname = '/crm/task-manager';
    let role = 'bd_rep';
    const Gate = loadComponent('../frontend/components/crm/onboarding/CrmOnboardingGate.tsx', {
        'next/navigation': { usePathname: () => pathname, useParams: () => ({ orgId: 'o1' }), useRouter: () => ({}) },
        'framer-motion': { motion: { div: ({ children }) => children }, AnimatePresence: () => null },
        'lucide-react': { Sparkles: () => null },
        '@/frontend/hooks/useCrmTour': {
            useCrmOnboarding: () => ({ isLoaded: true, completedCount: 0, totalCount: 4 }),
            TOUR_ORDER: [],
        },
        '@/frontend/context/AuthContext': { useAuth: () => ({ user: {}, membership: { org_role: role } }) },
        '@/frontend/constants/bdSuperAdmins': { isBdSuperAdmin: () => false },
    });
    const TaskManagerPage = loadComponent('../app/(dashboard)/[orgId]/crm/task-manager/page.tsx', {
        '@/frontend/components/task-manager/DepartmentTasksTab': () => 'Shared department tasks',
    });
    const render = () => renderToStaticMarkup(React.createElement(Gate, null, React.createElement(TaskManagerPage)));

    for (pathname of ['/crm/task-manager', '/o1/crm/task-manager']) {
        assert.match(render(), /Shared department tasks/);
    }
    for (pathname of ['/crm', '/crm/tasks']) {
        assert.match(render(), /CRM Onboarding/);
    }
    pathname = '/crm/task-manager';
    role = 'employee';
    assert.equal(render(), '');
});
