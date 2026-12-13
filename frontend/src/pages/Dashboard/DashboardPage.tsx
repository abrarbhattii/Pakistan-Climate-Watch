import { DashboardShell } from "../../layout/DashboardShell";
import { useEffect } from "react";
import { MonitoringMatrix } from "../../components/dashboard/MonitoringMatrix";
import { DataDrawer } from "../../components/dashboard/DataDrawer";
import { useExploreState } from "../../hooks/useExploreState";
import { useDashboardData } from "../../hooks/useDashboardData";
import { useDashboardStore } from "../../state/dashboardStore";
import "../../components/dashboard/dashboard-modules.css";

export const DashboardPage = () => {
  const explore = useExploreState({ queued: true });
  const {
    activeVariable,
    datasetLatest,
    detail,
    detailLoading,
    series,
    seriesLoading,
    seriesError,
  } = useDashboardData({ queued: true });
  const {
    alertsOnly,
    selectedRegion,
    focusModule,
    setFocusModule,
    setAlertsOnly,
    setSelectedRegion,
    setActiveProvince,
  } =
    useDashboardStore((state) => ({
      alertsOnly: state.alertsOnly,
      selectedRegion: state.selectedRegion,
      focusModule: state.focusModule,
      setFocusModule: state.setFocusModule,
      setAlertsOnly: state.setAlertsOnly,
      setSelectedRegion: state.setSelectedRegion,
      setActiveProvince: state.setActiveProvince,
    }));

  useEffect(() => {
    setActiveProvince(undefined, undefined);
    // Monitoring is alerts-first by default.
    setAlertsOnly(true);
    setSelectedRegion({
      level: "national",
      code: "pk",
      name: "Pakistan",
    });
  }, [setActiveProvince, setAlertsOnly, setSelectedRegion]);

  const workspace = (
    <div className="max-w-7xl mx-auto">
      <MonitoringMatrix
        explore={explore}
        detail={detail}
        alertsOnly={alertsOnly}
        series={series}
        activeVariable={activeVariable}
      />
    </div>
  );

  return (
    <>
      <DashboardShell pageTitle="Monitoring" workspace={workspace} />
      <DataDrawer
        open={focusModule === "data"}
        onClose={() => setFocusModule(null)}
        variables={explore.options?.variables}
        indices={explore.options?.indices}
        selectedRegion={detail}
      />
    </>
  );
};

