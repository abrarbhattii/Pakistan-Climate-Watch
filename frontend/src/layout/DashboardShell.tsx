import { ReactNode, useState } from "react";
import { NavLink } from "react-router-dom";
import {
  BarChart3,
  Compass,
  ChevronLeft,
  Database,
  Home,
  Menu,
  Map,
  TrendingUp,
  Clock,
} from "lucide-react";
import { ClimateGlobeBackdrop } from "../components/common/ClimateGlobeBackdrop";

type Props = {
  children?: ReactNode;
  filterRail?: ReactNode;
  workspace?: ReactNode;
  pageTitle?: string;
};

const NAV_LINKS = [
  { label: "Home", path: "/", icon: Home, disabled: false },
  { label: "Overview", path: "/overview", icon: Compass, disabled: false },
  { label: "Spatial", path: "/spatial", icon: Map, disabled: false },
  { label: "Monitoring", path: "/monitoring", icon: BarChart3, disabled: false },
  { label: "Analytics", path: "/analytics", icon: TrendingUp, disabled: false },
  { label: "Data", path: "/data", icon: Database, disabled: false },
];

export const DashboardShell = ({
  children,
  filterRail,
  workspace,
  pageTitle = "Overview",
}: Props) => {
  const [navOpen, setNavOpen] = useState(false);

  const renderedContent =
    children ??
    (filterRail || workspace ? (
      <div className="space-y-6">
        {filterRail && <div>{filterRail}</div>}
        {workspace}
      </div>
    ) : null);

  return (
    <div className="relative isolate min-h-screen overflow-x-clip font-sans text-gray-900">
      <ClimateGlobeBackdrop />
      <header className="sticky top-0 z-20 h-16 border-b border-teal-900/15 bg-[#e9eee4]/95 px-4 shadow-sm backdrop-blur-xl sm:px-6">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between gap-4">
          <NavLink to="/" className="flex min-w-0 items-center gap-2.5" aria-label="Pakistan Climate Watch home">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-teal-700 to-cyan-800 text-white shadow-card">
              <Clock className="h-4.5 w-4.5" />
            </span>
            <span className="min-w-0 leading-none">
              <span className="block text-[9px] font-bold tracking-[0.2em] text-gray-500">PAKISTAN</span>
              <span className="mt-1 block truncate font-display text-[12px] font-extrabold tracking-[0.1em] text-gray-900">
                CLIMATE WATCH
              </span>
            </span>
          </NavLink>

          <h1 className="sr-only">{pageTitle}</h1>

          <nav aria-label="Main navigation" className="hidden items-center gap-1 lg:flex">
            {NAV_LINKS.filter(({ path }) => path !== "/").map(({ label, path }) => (
              <NavLink
                key={label}
                to={path}
                end={path === "/"}
                className={({ isActive }) =>
                  [
                    "rounded-full px-3 py-2 text-[13px] font-semibold transition-colors",
                    isActive
                      ? "bg-teal-800 text-white shadow-sm"
                        : "text-gray-700 hover:bg-teal-100 hover:text-teal-950",
                  ].join(" ")
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <NavLink
              to="/"
              end
              aria-label="Go to Home"
              className={({ isActive }) =>
                [
                  "inline-flex h-9 items-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors",
                  isActive
                    ? "border-teal-800 bg-teal-800 text-white shadow-sm"
                    : "border-teal-900/15 bg-white/70 text-teal-900 hover:bg-teal-50",
                ].join(" ")
              }
            >
              <Home className="h-4 w-4" />
              <span className="hidden sm:inline">Home</span>
            </NavLink>
            <button
              type="button"
              onClick={() => setNavOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-teal-900/15 bg-white text-teal-900 transition-colors hover:bg-teal-50 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Drawer nav (no fixed sidebar) */}
      {navOpen && (
        <div className="fixed inset-0 z-40">
          <button
            type="button"
            aria-label="Close navigation menu"
            className="absolute inset-0 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setNavOpen(false)}
          />
        <aside
            role="dialog"
            aria-modal="true"
            className="absolute left-0 top-0 h-full w-[280px] border-r border-teal-900/10 bg-white/95 p-4 shadow-card backdrop-blur-md"
        >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                Navigation
              </span>
            <button
              type="button"
                onClick={() => setNavOpen(false)}
                aria-label="Close navigation menu"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-teal-900/10 bg-white transition-colors hover:bg-teal-50"
            >
                <ChevronLeft className="h-4 w-4 text-gray-600" />
            </button>
          </div>

            <nav className="mt-4 space-y-1">
            {NAV_LINKS.map(({ label, path, icon: Icon, disabled }) =>
              disabled ? (
                <button
                  key={label}
                  type="button"
                    className="flex w-full cursor-not-allowed items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-gray-300"
                  disabled
                >
                  <Icon className="w-4 h-4" />
                    <span>{label}</span>
                </button>
              ) : (
                <NavLink
                  key={label}
                  to={path}
                    end={path === "/"}
                    onClick={() => setNavOpen(false)}
                  className={({ isActive }) =>
                    [
                        "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors",
                      isActive
                        ? "bg-teal-50 text-teal-900"
                          : "text-gray-700 hover:bg-teal-50",
                    ].join(" ")
                  }
                >
                  <Icon className="w-4 h-4" />
                    <span>{label}</span>
                </NavLink>
              ),
            )}
          </nav>
        </aside>
        </div>
      )}

      <main className="relative z-10 min-w-0 space-y-4 bg-transparent p-4">
          {renderedContent}
        </main>
    </div>
  );
};
