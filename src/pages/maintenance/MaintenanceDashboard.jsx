import React, { useState, useEffect, useMemo } from 'react';
import { useNavAccess } from "../../hooks/useNavAccess";
import { useNavigate } from 'react-router-dom';
import { supabase } from './lib/maintenanceClient';
import { 
  FileText, 
  Calendar, 
  Users, 
  ShoppingCart,
  MapPin,
  TrendingUp,
  Bell,
  RefreshCw,
  X
} from 'lucide-react';
import DateRangeCalendar from './components/DateRangeCalendar';
import { formatDateDdMmYyyy } from '../../utils/dateDisplay';
import {
  SparkKpi,
  ChartPanel,
  AreaTrendChart,
  DonutChart,
  RadialScoreChart,
  sparkFromValue,
  bucketByDay,
  countByKey,
  CHART_SERIES,
} from '../../components/charts/DashboardCharts';
import { maintenanceTable, MAINTENANCE_SCHEMA } from '../../services/maintenanceApi';

// Rupee Icon Component
const RupeeIcon = ({ className = '' }) => {
  return (
    <span 
      className={`${className} inline-flex items-center justify-center`}
      style={{ 
        fontFamily: 'var(--font-sans)', 
        fontWeight: 'bold',
        lineHeight: '1'
      }}
    >
      ₹
    </span>
  );
};

const MaintenanceDashboard = () => {
  const navigate = useNavigate();
  const { canSeePath } = useNavAccess();
  const [stats, setStats] = useState({
    totalEnquiries: 0,
    totalQuotations: 0,
    totalClients: 0,
    totalProducts: 0,
  });
  const [dateRange, setDateRange] = useState({
    startDate: '',
    endDate: '',
  });
  const [enquiriesInRange, setEnquiriesInRange] = useState([]);
  const [loadingEnquiries, setLoadingEnquiries] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revisionNotifications, setRevisionNotifications] = useState([]);
  const [siteVisitNotifications, setSiteVisitNotifications] = useState([]);
  const [showNotifications, setShowNotifications] = useState(false);

  useEffect(() => {
    fetchStats();
    fetchEnquiriesInRange();
    fetchRevisionNotifications();
    fetchSiteVisitNotifications();
    
    // Set up real-time subscription for revision notifications
    const revisionSubscription = supabase
      .channel('revision-notifications')
      .on('postgres_changes', 
        { event: 'INSERT', schema: MAINTENANCE_SCHEMA, table: 'quotation_revisions' },
        (payload) => {
          checkRevisionDueToday(payload.new);
        }
      )
      .subscribe();

    // Set up real-time subscription for site visit notifications
    const siteVisitSubscription = supabase
      .channel('site-visit-notifications')
      .on('postgres_changes', 
        { event: '*', schema: MAINTENANCE_SCHEMA, table: 'site_visits' },
        () => {
          fetchSiteVisitNotifications();
        }
      )
      .subscribe();

    // Check for revisions due today on load
    checkRevisionsDueToday();

    return () => {
      revisionSubscription.unsubscribe();
      siteVisitSubscription.unsubscribe();
    };
  }, [dateRange]);

  const fetchStats = async () => {
    try {
      const [enquiries, quotations, clients, products] = await Promise.all([
        maintenanceTable('enquiries').select('id', { count: 'exact', head: true }),
        maintenanceTable('quotations').select('id', { count: 'exact', head: true }),
        maintenanceTable('clients').select('id', { count: 'exact', head: true }),
        supabase.from('marketing_products').select('id', { count: 'exact', head: true }),
      ]);

      setStats({
        totalEnquiries: enquiries.error ? 0 : enquiries.count || 0,
        totalQuotations: quotations.error ? 0 : quotations.count || 0,
        totalClients: clients.error ? 0 : clients.count || 0,
        totalProducts: products.error ? 0 : products.count || 0,
      });
      setLoading(false);
    } catch (error) {
      console.error('Error fetching stats:', error);
      setLoading(false);
    }
  };

  const fetchEnquiriesInRange = async () => {
    try {
      // Only fetch if both dates are selected
      if (!dateRange.startDate || !dateRange.endDate) {
        setEnquiriesInRange([]);
        setLoadingEnquiries(false);
        return;
      }

      setLoadingEnquiries(true);
      const query = maintenanceTable('enquiries')
        .select(`
          id,
          enquiry_number,
          enquiry_date,
          source,
          status,
          estimated_value,
          maintenance_clients:client_id (id, client_name)
        `)
        .gte('enquiry_date', dateRange.startDate)
        .lte('enquiry_date', dateRange.endDate)
        .order('enquiry_date', { ascending: false });

      const { data, error } = await query;
      
      if (error) throw error;
      setEnquiriesInRange(data || []);
      setLoadingEnquiries(false);
    } catch (error) {
      console.error('Error fetching enquiries in date range:', error);
      setLoadingEnquiries(false);
    }
  };

  const handleViewAllEnquiries = (e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (dateRange.startDate && dateRange.endDate) {
      navigate(`/app/maintenance/enquiry-master?startDate=${dateRange.startDate}&endDate=${dateRange.endDate}`, { replace: false });
    } else {
      navigate('/app/maintenance/enquiry-master', { replace: false });
    }
  };

  const fetchRevisionNotifications = async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      
      // Fetch revisions due today
      const { data: revisions, error } = await maintenanceTable('quotation_revisions')
        .select(`
          *,
          maintenance_quotations:quotation_id (
            id,
            quotation_number,
            maintenance_clients:client_id (client_name, contact_email)
          )
        `)
        .eq('revision_date', today)
        .order('created_at', { ascending: false });

      if (error) throw error;
      
      // Deduplicate: Get unique revisions by quotation_id and revision_number
      const uniqueRevisions = [];
      const seen = new Set();
      
      (revisions || []).forEach(rev => {
        const key = `${rev.quotation_id}_${rev.revision_number}`;
        if (!seen.has(key)) {
          seen.add(key);
          uniqueRevisions.push(rev);
        }
      });
      
      setRevisionNotifications(uniqueRevisions);
    } catch (error) {
      console.error('Error fetching revision notifications:', error);
    }
  };

  const checkRevisionsDueToday = async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      
      const { data: revisions } = await maintenanceTable('quotation_revisions')
        .select(`
          *,
          maintenance_quotations:quotation_id (
            id,
            quotation_number,
            maintenance_clients:client_id (client_name, contact_email)
          )
        `)
        .eq('revision_date', today);

      if (revisions && revisions.length > 0) {
        // Deduplicate
        const uniqueRevisions = [];
        const seen = new Set();
        
        revisions.forEach(rev => {
          const key = `${rev.quotation_id}_${rev.revision_number}`;
          if (!seen.has(key)) {
            seen.add(key);
            uniqueRevisions.push(rev);
          }
        });
        
        setRevisionNotifications(uniqueRevisions);
      }
    } catch (error) {
      console.error('Error checking revisions:', error);
    }
  };

  const checkRevisionDueToday = async (revision) => {
    const today = new Date().toISOString().split('T')[0];
    if (revision.revision_date === today) {
      await fetchRevisionNotifications();
    }
  };

  const fetchSiteVisitNotifications = async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      
      // Fetch site visits scheduled for today
      const { data: visits, error } = await maintenanceTable('site_visits')
        .select('*')
        .eq('visit_date', today)
        .order('visit_date', { ascending: true });

      if (error) {
        console.error('Error fetching site visit notifications:', error);
        setSiteVisitNotifications([]);
        return;
      }
      
      setSiteVisitNotifications(visits || []);
    } catch (error) {
      console.error('Error fetching site visit notifications:', error);
      setSiteVisitNotifications([]);
    }
  };

  const handleDismissNotification = (revisionId) => {
    setRevisionNotifications(prev => prev.filter(r => r.id !== revisionId));
  };

  const handleDismissSiteVisitNotification = (visitId) => {
    setSiteVisitNotifications(prev => prev.filter(v => v.id !== visitId));
  };

  const totalNotifications = revisionNotifications.length + siteVisitNotifications.length;

  const dashboardCards = [
    {
      icon: FileText,
      label: 'Enquiry Master',
      path: '/app/maintenance/enquiry-master',
      iconWrap: 'bg-red-100 text-red-700',
    },
    {
      icon: RupeeIcon,
      label: 'Quotation Tracker',
      path: '/app/maintenance/quotation-tracker',
      iconWrap: 'bg-green-100 text-green-700',
    },
    {
      icon: Calendar,
      label: 'Follow-up Planner',
      path: '/app/maintenance/follow-up-planner',
      iconWrap: 'bg-violet-100 text-violet-700',
    },
    {
      icon: MapPin,
      label: 'Expo / Visit Tracker',
      path: '/app/maintenance/expo-seminar',
      iconWrap: 'bg-orange-100 text-orange-700',
    },
    {
      icon: ShoppingCart,
      label: 'Contracts / Purchase Orders',
      path: '/app/maintenance/purchase-orders',
      iconWrap: 'bg-indigo-100 text-indigo-700',
    },
  ];

  const kpiCards = [
    {
      title: 'Total enquiries',
      subtitle: 'All enquiries captured',
      value: loading ? '...' : stats.totalEnquiries,
      raw: stats.totalEnquiries,
      color: CHART_SERIES[0],
    },
    {
      title: 'Total quotations',
      subtitle: 'Across all revisions',
      value: loading ? '...' : stats.totalQuotations,
      raw: stats.totalQuotations,
      color: CHART_SERIES[1],
    },
    {
      title: 'Total clients',
      subtitle: 'Active client master',
      value: loading ? '...' : stats.totalClients,
      raw: stats.totalClients,
      color: CHART_SERIES[2],
    },
    {
      title: 'Total products',
      subtitle: 'Product catalog entries',
      value: loading ? '...' : stats.totalProducts,
      raw: stats.totalProducts,
      color: CHART_SERIES[3],
    },
  ];

  // Enquiry trend: bucket the currently loaded enquiry list by day when a date
  // range is selected, otherwise derive a gentle trend from the running total.
  const enquiryTrendData = useMemo(() => {
    if (enquiriesInRange.length > 0) {
      return bucketByDay(enquiriesInRange, 'enquiry_date', 14);
    }
    return sparkFromValue(stats.totalEnquiries, 14).map((v, i) => ({ name: `D${i + 1}`, value: v }));
  }, [enquiriesInRange, stats.totalEnquiries]);

  // Status mix: from the loaded enquiries when available, otherwise fall back
  // to the overall KPI breakdown.
  const statusMixData = useMemo(() => {
    if (enquiriesInRange.length > 0) {
      return countByKey(enquiriesInRange, (r) => r.status || 'Other');
    }
    return [
      { name: 'Enquiries', value: stats.totalEnquiries },
      { name: 'Quotations', value: stats.totalQuotations },
      { name: 'Clients', value: stats.totalClients },
      { name: 'Products', value: stats.totalProducts },
    ];
  }, [enquiriesInRange, stats]);

  const conversionScore = {
    value: stats.totalQuotations,
    max: Math.max(stats.totalEnquiries, 1),
  };

  return (
    <div className="w-full overflow-y-auto bg-gradient-to-b from-slate-50/70 to-white">
      <div className="flex w-full flex-col gap-2">
        <div className="rounded-xl border border-slate-200 bg-white/95 px-3 py-2 shadow-sm sm:px-3.5 sm:py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="rounded-lg border border-red-100/80 bg-red-50 p-1.5 ring-1 ring-red-100 shadow-sm">
                <TrendingUp className="h-4 w-4 text-red-600 sm:h-5 sm:w-5" />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-base font-bold text-gray-900 sm:text-lg">
                  Maintenance Dashboard
                </h1>
                <p className="truncate text-[11px] text-gray-500 sm:text-xs">
                  Overview of maintenance activities
                </p>
              </div>
            </div>
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setShowNotifications(!showNotifications)}
                className="relative rounded-lg bg-red-50 p-2 ring-1 ring-red-100 transition-colors hover:bg-red-100/80"
              >
                <Bell className="h-5 w-5 text-red-600" />
                {totalNotifications > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-[10px] font-semibold text-white">
                    {totalNotifications}
                  </span>
                )}
              </button>
              {showNotifications && (
                <div className="absolute right-0 z-50 mt-1.5 max-h-80 w-72 overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl sm:w-80">
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/50 px-3 py-2">
                    <h3 className="text-sm font-semibold text-gray-900">Notifications</h3>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setShowNotifications(false);
                      }}
                      className="rounded p-1 hover:bg-gray-100"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="p-1.5">
                    {siteVisitNotifications.length > 0 && (
                      <div className="mb-1.5">
                        <h4 className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wide text-gray-700">
                          Site Visits Today
                        </h4>
                        {siteVisitNotifications.map((visit) => (
                          <div
                            key={visit.id}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              navigate('/app/maintenance/follow-up-planner', { replace: false });
                              setShowNotifications(false);
                            }}
                            className="mb-1.5 cursor-pointer rounded-lg border border-yellow-200 bg-yellow-50 p-2.5 transition-colors hover:bg-yellow-100"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <Users className="h-3.5 w-3.5 shrink-0 text-yellow-600" />
                                  <p className="truncate text-sm font-medium text-gray-900">
                                    {visit.visitor_name || 'Site Visit'}
                                  </p>
                                </div>
                                <p className="mt-0.5 text-[11px] text-gray-600">
                                  {visit.company_name || visit.client_name || 'Company'} — today
                                </p>
                                {visit.site_location ? (
                                  <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                    {visit.site_location}
                                  </p>
                                ) : null}
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDismissSiteVisitNotification(visit.id);
                                }}
                                className="shrink-0 rounded p-1 hover:bg-yellow-200"
                              >
                                <X className="h-3 w-3 text-gray-500" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {revisionNotifications.length > 0 && (
                      <div>
                        {siteVisitNotifications.length > 0 ? (
                          <h4 className="mb-1 mt-1.5 px-2 text-[10px] font-semibold uppercase tracking-wide text-gray-700">
                            Revision Reminders
                          </h4>
                        ) : null}
                        {revisionNotifications.map((revision) => (
                          <div
                            key={revision.id}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              navigate('/app/maintenance/follow-up-planner', { replace: false });
                              setShowNotifications(false);
                            }}
                            className="mb-1.5 cursor-pointer rounded-lg border border-red-100 bg-red-50/80 p-2.5 transition-colors hover:bg-red-50"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <RefreshCw className="h-3.5 w-3.5 shrink-0 text-red-600" />
                                  <p className="truncate text-sm font-medium text-gray-900">
                                    {revision.maintenance_quotations?.quotation_number || 'Quotation'}
                                  </p>
                                </div>
                                <p className="mt-0.5 text-[11px] text-gray-600">
                                  Revision #{revision.revision_number} due today
                                </p>
                                {revision.remarks ? (
                                  <p className="mt-0.5 truncate text-[11px] text-gray-700">{revision.remarks}</p>
                                ) : null}
                                {revision.maintenance_quotations?.maintenance_clients ? (
                                  <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                    {revision.maintenance_quotations.maintenance_clients.client_name}
                                  </p>
                                ) : null}
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDismissNotification(revision.id);
                                }}
                                className="shrink-0 rounded p-1 hover:bg-red-100"
                              >
                                <X className="h-3 w-3 text-gray-500" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {totalNotifications === 0 ? (
                      <div className="px-2 py-3 text-center text-xs text-gray-500">No notifications</div>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {kpiCards.map((card) => (
            <SparkKpi
              key={card.title}
              label={card.title}
              value={card.value}
              sub={card.subtitle}
              series={sparkFromValue(card.raw)}
              color={card.color}
              className="!px-2.5 !py-2 sm:!px-3 sm:!py-2.5"
            />
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2 lg:grid-cols-4">
          <ChartPanel
            title="Enquiry trend"
            subtitle={enquiriesInRange.length > 0 ? 'Selected date range' : 'Indicative, based on total enquiries'}
            className="lg:col-span-2"
            height={170}
          >
            <AreaTrendChart
              data={enquiryTrendData}
              series={[{ key: 'value', name: 'Enquiries', color: CHART_SERIES[0] }]}
              height={170}
            />
          </ChartPanel>
          <ChartPanel
            title="Enquiry mix"
            subtitle={enquiriesInRange.length > 0 ? 'By status' : 'By record type'}
            height={170}
          >
            <DonutChart data={statusMixData} centerLabel="Total" height={150} />
          </ChartPanel>
          <ChartPanel title="Quotation conversion" subtitle="Quotations vs enquiries" height={170}>
            <RadialScoreChart
              value={conversionScore.value}
              max={conversionScore.max}
              label="Conversion"
              color={CHART_SERIES[1]}
              height={150}
            />
          </ChartPanel>
        </div>

        <div className="grid grid-cols-1 items-start gap-2 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <div className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm sm:p-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                Quick actions
              </h2>
              <p className="mb-2 mt-0.5 text-[11px] text-gray-500">Open a maintenance page</p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                {dashboardCards.filter((card) => canSeePath(card.path)).map((card, index) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={index}
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        navigate(card.path, { replace: false });
                      }}
                      className="relative flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2 text-left transition-colors hover:bg-slate-100"
                    >
                      <div className={`rounded-md p-1.5 ${card.iconWrap}`}>
                        <Icon className="h-4 w-4" />
                      </div>
                      <span className="pr-1 text-sm font-semibold leading-snug text-gray-900">
                        {card.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-2.5 shadow-sm sm:p-3">
            <div className="mb-1.5 flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-red-600" />
              <h2 className="text-sm font-semibold text-gray-900">Enquiry Calendar</h2>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-center">
                <DateRangeCalendar
                  startDate={dateRange.startDate}
                  endDate={dateRange.endDate}
                  onDateRangeChange={setDateRange}
                />
              </div>

              {dateRange.startDate && dateRange.endDate ? (
                loadingEnquiries ? (
                  <div className="rounded-lg border border-red-100/80 bg-gradient-to-r from-red-50 to-amber-50 p-2.5 text-center">
                    <div className="flex animate-pulse items-center justify-center gap-2">
                      <div className="h-1.5 w-1.5 rounded-full bg-red-600" />
                      <p className="text-xs text-gray-600">Loading...</p>
                    </div>
                  </div>
                ) : enquiriesInRange.length > 0 ? (
                  <div className="space-y-2">
                    <div className="rounded-lg border border-red-100 bg-gradient-to-r from-red-50 to-amber-50 p-2 shadow-sm">
                      <p className="mb-0.5 text-[10px] text-gray-600">
                        {formatDateDdMmYyyy(dateRange.startDate)} to {formatDateDdMmYyyy(dateRange.endDate)}
                      </p>
                      <div className="flex items-baseline gap-1.5">
                        <p className="text-base font-bold text-red-800">{enquiriesInRange.length}</p>
                        <p className="text-[10px] text-gray-600">enquiries</p>
                      </div>
                    </div>

                    <div
                      className="max-h-56 space-y-1 overflow-y-auto pr-0.5 sm:max-h-64"
                      style={{
                        scrollbarWidth: 'thin',
                        scrollbarColor: 'rgba(220, 38, 38, 0.45) var(--surface-sunken)',
                      }}
                    >
                      {enquiriesInRange.map((enquiry) => (
                        <div
                          key={enquiry.id}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            navigate(
                              `/app/maintenance/enquiry-master?startDate=${dateRange.startDate}&endDate=${dateRange.endDate}`,
                              { replace: false }
                            );
                          }}
                          className="group cursor-pointer rounded-lg border border-gray-200 bg-white p-2 transition-all hover:border-red-200 hover:bg-red-50/60 hover:shadow-sm active:scale-[0.98]"
                        >
                          <div className="mb-0.5 flex items-center gap-1.5">
                            <p className="truncate text-xs font-bold text-gray-900 group-hover:text-red-800">
                              {enquiry.enquiry_number}
                            </p>
                            <span
                              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                                enquiry.status === 'Converted'
                                  ? 'bg-green-100 text-green-700'
                                  : enquiry.status === 'New'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-gray-100 text-gray-700'
                              }`}
                            >
                              {enquiry.status === 'Converted' ? 'Converted' : enquiry.status}
                            </span>
                          </div>
                          <p className="truncate text-[11px] font-medium text-gray-700">
                            {enquiry.maintenance_clients?.client_name || 'No Client'}
                          </p>
                          <p className="text-[10px] text-gray-500">
                            {formatDateDdMmYyyy(enquiry.enquiry_date)}
                          </p>
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={handleViewAllEnquiries}
                      className="w-full rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-red-700 active:bg-red-800"
                    >
                      View All in Enquiry Master
                    </button>
                  </div>
                ) : (
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-2.5">
                    <p className="text-center text-xs text-gray-600">
                      No enquiries from {formatDateDdMmYyyy(dateRange.startDate)} to{' '}
                      {formatDateDdMmYyyy(dateRange.endDate)}
                    </p>
                  </div>
                )
              ) : (
                <div className="rounded-lg border border-slate-200/90 bg-gradient-to-r from-slate-50 to-red-50/40 p-2.5 text-center">
                  <p className="text-xs text-gray-500">Select a date range to view enquiries</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MaintenanceDashboard;

