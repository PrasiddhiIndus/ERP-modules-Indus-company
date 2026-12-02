import React, { useState, useEffect, useMemo } from 'react';
import { useNavAccess } from "../../hooks/useNavAccess";
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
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
  countByKey,
  CHART_SERIES,
} from '../../components/charts/DashboardCharts';

function isoDay(offset = 0, from = new Date()) {
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  date.setDate(date.getDate() + offset);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function dayKey(value) {
  const match = String(value || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function shortDayLabel(key) {
  const [, month, day] = String(key || "").split("-");
  return month && day ? `${day}/${month}` : key;
}

function weekStart(key) {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const weekday = date.getDay();
  date.setDate(date.getDate() - (weekday === 0 ? 6 : weekday - 1));
  return isoDay(0, date);
}

function daysBetween(start, end) {
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  const cursor = new Date(ys, ms - 1, ds);
  const last = new Date(ye, me - 1, de);
  const keys = [];
  while (cursor <= last && keys.length < 400) {
    keys.push(isoDay(0, cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}

function countTick(value) {
  return String(Math.round(Number(value) || 0));
}

function inrCompact(value) {
  const amount = Math.round(Number(value) || 0);
  return `₹${amount.toLocaleString("en-IN")}`;
}

function quotationBaseNumber(quotationNumber) {
  return String(quotationNumber || "").split("/R")[0];
}

function quotationFamilies(quotations) {
  const families = new Map();
  (quotations || []).forEach((quotation) => {
    const base = quotationBaseNumber(quotation.quotation_number) || String(quotation.id);
    if (!families.has(base)) families.set(base, []);
    families.get(base).push(quotation);
  });
  return families;
}

function purchaseOrdersForQuotations(quotations, contracts, linkedQuotes) {
  const byId = new Map();
  (contracts || []).forEach((contract) => {
    if (contract?.quotation_id && !byId.has(contract.quotation_id)) byId.set(contract.quotation_id, contract);
  });
  const known = new Map();
  [...(quotations || []), ...(linkedQuotes || [])].forEach((quotation) => {
    if (quotation?.id) known.set(quotation.id, quotation);
  });
  const families = quotationFamilies(quotations);
  return [...families.entries()].map(([base, members]) => {
    const related = [...known.values()].filter((quotation) => quotationBaseNumber(quotation.quotation_number) === base || members.some((item) => item.id === quotation.id));
    const purchaseOrder = related.map((quotation) => byId.get(quotation.id)).find(Boolean) || null;
    return purchaseOrder ? { base, quotations: members, purchaseOrder } : null;
  }).filter(Boolean);
}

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

const MarketingDashboard = () => {
  const navigate = useNavigate();
  const { canSeePath } = useNavAccess();
  const [stats, setStats] = useState({
    totalEnquiries: 0,
    totalQuotations: 0,
    totalClients: 0,
    totalProducts: 0,
    convertedQuotations: 0,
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
  const [chartSeries, setChartSeries] = useState({
    start: "",
    end: "",
    enquiries: [],
    quotations: [],
    quotedEnquiryIds: [],
    contractQuoteIds: [],
    contracts: [],
    linkedQuotes: [],
    clients: [],
    products: [],
  });
  const [loadingCharts, setLoadingCharts] = useState(true);

  useEffect(() => {
    fetchStats();
    fetchEnquiriesInRange();
    fetchChartSeries();
    fetchRevisionNotifications();
    fetchSiteVisitNotifications();
    
    // Set up real-time subscription for revision notifications
    const revisionSubscription = supabase
      .channel('revision-notifications')
      .on('postgres_changes', 
        { event: 'INSERT', schema: 'public', table: 'marketing_quotation_revisions' },
        (payload) => {
          checkRevisionDueToday(payload.new);
        }
      )
      .subscribe();

    // Set up real-time subscription for site visit notifications
    const siteVisitSubscription = supabase
      .channel('site-visit-notifications')
      .on('postgres_changes', 
        { event: '*', schema: 'public', table: 'marketing_site_visits' },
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
      const [enquiries, quotations, clients, products, contracts] = await Promise.all([
        supabase.from('marketing_enquiries').select('id', { count: 'exact', head: true }),
        supabase.from('marketing_quotations').select('id', { count: 'exact', head: true }),
        supabase.from('marketing_clients').select('id', { count: 'exact', head: true }),
        supabase.from('marketing_products').select('id', { count: 'exact', head: true }),
        supabase.from('marketing_contracts').select('quotation_id').not('quotation_id', 'is', null),
      ]);

      const convertedQuotations = contracts.error
        ? 0
        : new Set((contracts.data || []).map((row) => row.quotation_id).filter(Boolean)).size;

      setStats({
        totalEnquiries: enquiries.error ? 0 : enquiries.count || 0,
        totalQuotations: quotations.error ? 0 : quotations.count || 0,
        totalClients: clients.error ? 0 : clients.count || 0,
        totalProducts: products.error ? 0 : products.count || 0,
        convertedQuotations,
      });
      setLoading(false);
    } catch (error) {
      console.error('Error fetching stats:', error);
      setLoading(false);
    }
  };

  const fetchChartSeries = async () => {
    const end = dateRange.endDate || isoDay(0);
    const start = dateRange.startDate || isoDay(-29);
    const from = start <= end ? start : end;
    const to = start <= end ? end : start;
    setLoadingCharts(true);
    try {
      const [enquiries, quotations, clients, products] = await Promise.all([
        supabase
          .from("marketing_enquiries")
          .select("id, enquiry_number, enquiry_date, status, estimated_value")
          .gte("enquiry_date", from)
          .lte("enquiry_date", to)
          .order("enquiry_date", { ascending: true })
          .limit(5000),
        supabase
          .from("marketing_quotations")
          .select("id, quotation_number, quotation_date, status, enquiry_id, total_amount")
          .gte("quotation_date", from)
          .lte("quotation_date", to)
          .order("quotation_date", { ascending: true })
          .limit(5000),
        supabase.from("marketing_clients").select("created_at").gte("created_at", `${from}T00:00:00`).lte("created_at", `${to}T23:59:59`).limit(5000),
        supabase.from("marketing_products").select("created_at").gte("created_at", `${from}T00:00:00`).lte("created_at", `${to}T23:59:59`).limit(5000),
      ]);
      if (enquiries.error) console.error("Marketing enquiries chart", enquiries.error);
      if (quotations.error) console.error("Marketing quotations chart", quotations.error);
      const enquiryIds = enquiries.error ? [] : (enquiries.data || []).map((row) => row.id).filter(Boolean);
      const quotedEnquiryIds = [];
      for (let index = 0; index < enquiryIds.length; index += 100) {
        const chunk = enquiryIds.slice(index, index + 100);
        const linked = await supabase.from("marketing_quotations").select("enquiry_id").in("enquiry_id", chunk);
        if (linked.error) {
          console.error("Marketing quoted enquiries", linked.error);
          break;
        }
        (linked.data || []).forEach((row) => {
          if (row.enquiry_id) quotedEnquiryIds.push(row.enquiry_id);
        });
      }
      const periodQuotes = quotations.error ? [] : quotations.data || [];
      const bases = [...new Set(periodQuotes.map((row) => quotationBaseNumber(row.quotation_number)).filter(Boolean))];
      const linkedQuotes = [];
      for (let index = 0; index < bases.length; index += 40) {
        const chunk = bases.slice(index, index + 40);
        const filter = chunk.map((base) => `quotation_number.eq.${base},quotation_number.like.${base}/R%`).join(",");
        const linked = await supabase.from("marketing_quotations").select("id, quotation_number").or(filter).limit(2000);
        if (linked.error) {
          console.error("Marketing quotation revisions", linked.error);
          break;
        }
        linkedQuotes.push(...(linked.data || []));
      }
      const quoteIds = [...new Set([...periodQuotes, ...linkedQuotes].map((row) => row.id).filter(Boolean))];
      const contractRows = [];
      for (let index = 0; index < quoteIds.length; index += 100) {
        const chunk = quoteIds.slice(index, index + 100);
        const linked = await supabase
          .from("marketing_contracts")
          .select("id, quotation_id, po_number, po_date, po_value, contract_number")
          .in("quotation_id", chunk);
        if (linked.error) {
          console.error("Marketing purchase orders", linked.error);
          break;
        }
        contractRows.push(...(linked.data || []).filter((row) => row.quotation_id));
      }
      setChartSeries({
        start: from,
        end: to,
        enquiries: enquiries.error ? [] : enquiries.data || [],
        quotations: quotations.error ? [] : quotations.data || [],
        quotedEnquiryIds,
        contracts: contractRows,
        linkedQuotes,
        clients: clients.error ? [] : clients.data || [],
        products: products.error ? [] : products.data || [],
      });
    } catch (error) {
      console.error("Error fetching marketing chart data", error);
    } finally {
      setLoadingCharts(false);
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
      const query = supabase
        .from('marketing_enquiries')
        .select(`
          id,
          enquiry_number,
          enquiry_date,
          source,
          status,
          estimated_value,
          marketing_clients:client_id (id, client_name)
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
      navigate(`/app/marketing/enquiry-master?startDate=${dateRange.startDate}&endDate=${dateRange.endDate}`, { replace: false });
    } else {
      navigate('/app/marketing/enquiry-master', { replace: false });
    }
  };

  const fetchRevisionNotifications = async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      
      // Fetch revisions due today
      const { data: revisions, error } = await supabase
        .from('marketing_quotation_revisions')
        .select(`
          *,
          marketing_quotations:quotation_id (
            id,
            quotation_number,
            marketing_clients:client_id (client_name, contact_email)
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
      
      const { data: revisions } = await supabase
        .from('marketing_quotation_revisions')
        .select(`
          *,
          marketing_quotations:quotation_id (
            id,
            quotation_number,
            marketing_clients:client_id (client_name, contact_email)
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
      const { data: visits, error } = await supabase
        .from('marketing_site_visits')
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
      path: '/app/marketing/enquiry-master',
      iconWrap: 'bg-red-100 text-red-700',
    },
    {
      icon: RupeeIcon,
      label: 'Quotation Tracker',
      path: '/app/marketing/quotation-tracker',
      iconWrap: 'bg-green-100 text-green-700',
    },
    {
      icon: Calendar,
      label: 'Follow-up Planner',
      path: '/app/marketing/follow-up-planner',
      iconWrap: 'bg-violet-100 text-violet-700',
    },
    {
      icon: MapPin,
      label: 'Expo / Visit Tracker',
      path: '/app/marketing/expo-seminar',
      iconWrap: 'bg-orange-100 text-orange-700',
    },
    {
      icon: ShoppingCart,
      label: 'Contracts / Purchase Orders',
      path: '/app/marketing/purchase-orders',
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

  const periodLabel = chartSeries.start && chartSeries.end
    ? `${formatDateDdMmYyyy(chartSeries.start)} to ${formatDateDdMmYyyy(chartSeries.end)}`
    : "Last 30 days";

  const bucketRows = (rows, dateField) => {
    const start = chartSeries.start;
    const end = chartSeries.end;
    if (!start || !end) return [];
    const span = daysBetween(start, end);
    const weekly = span.length > 31;
    const cells = new Map();
    const ensure = (key) => {
      if (!cells.has(key)) {
        cells.set(key, {
          name: shortDayLabel(key),
          fullName: weekly ? `Week of ${formatDateDdMmYyyy(key)}` : formatDateDdMmYyyy(key),
          value: 0,
          amount: 0,
        });
      }
      return cells.get(key);
    };
    if (!weekly) span.forEach(ensure);
    (rows || []).forEach((row) => {
      const key = dayKey(row?.[dateField] || row?.created_at);
      if (!key || key < start || key > end) return;
      const bucket = weekly ? weekStart(key) : key;
      const cell = ensure(bucket);
      cell.value += 1;
      cell.amount += Number(row.estimated_value) || 0;
    });
    return [...cells.values()].map((cell) => ({
      ...cell,
      _hint: cell.value
        ? `${cell.value} ${cell.value === 1 ? "enquiry was" : "enquiries were"} received ${weekly ? "in this week" : "on this date"}${cell.amount ? `. Estimated value ${inrCompact(cell.amount)}` : ""}.`
        : "No enquiries on this date",
    }));
  };

  const enquiryTrendData = useMemo(
    () => bucketRows(chartSeries.enquiries, "enquiry_date"),
    [chartSeries]
  );
  const quotationSpark = useMemo(
    () => bucketRows(chartSeries.quotations, "quotation_date").map((row) => row.value),
    [chartSeries]
  );
  const clientSpark = useMemo(
    () => bucketRows(chartSeries.clients, "created_at").map((row) => row.value),
    [chartSeries]
  );
  const productSpark = useMemo(
    () => bucketRows(chartSeries.products, "created_at").map((row) => row.value),
    [chartSeries]
  );

  const statusMixData = useMemo(() => {
    const rows = countByKey(chartSeries.enquiries, (row) => row.status || "Not set");
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    return rows.map((row) => ({
      ...row,
      fullName: `${row.name} enquiries`,
      _hint: total ? `${Math.round((row.value / total) * 100)}% of ${total} enquiries in this period` : "No enquiries in this period",
    }));
  }, [chartSeries.enquiries]);

  const quotedEnquiryCount = useMemo(
    () => new Set(chartSeries.quotedEnquiryIds).size,
    [chartSeries.quotedEnquiryIds]
  );

  const quotationFamilyCount = useMemo(
    () => quotationFamilies(chartSeries.quotations).size,
    [chartSeries.quotations]
  );
  const wonQuotations = useMemo(
    () => purchaseOrdersForQuotations(chartSeries.quotations, chartSeries.contracts, chartSeries.linkedQuotes),
    [chartSeries.quotations, chartSeries.contracts, chartSeries.linkedQuotes]
  );
  const wonQuotationCount = wonQuotations.length;
  const wonValue = wonQuotations.reduce((sum, row) => sum + (Number(row.purchaseOrder?.po_value) || 0), 0);

  const enquiryCount = chartSeries.enquiries.length;
  const quotedShare = enquiryCount ? Math.round((quotedEnquiryCount / enquiryCount) * 100) : 0;
  const wonShare = quotationFamilyCount ? Math.round((wonQuotationCount / quotationFamilyCount) * 100) : 0;
  const conversionScore = {
    value: quotedEnquiryCount,
    max: Math.max(enquiryCount, 1),
    label: enquiryCount ? `${quotedEnquiryCount} of ${enquiryCount}` : "No enquiries",
    hint: enquiryCount
      ? `${quotedEnquiryCount} of ${enquiryCount} enquiries in this period have a quotation. That is ${quotedShare}%.`
      : "No enquiries in this period.",
  };
  const businessConversion = {
    value: wonQuotationCount,
    max: Math.max(quotationFamilyCount, 1),
    label: quotationFamilyCount ? `${wonQuotationCount} of ${quotationFamilyCount}` : "No quotations",
    hint: quotationFamilyCount
      ? `${wonQuotationCount} of ${quotationFamilyCount} quotations dated in this period became a purchase order. Revisions of the same quotation count once. That is ${wonShare}%${wonValue ? `. Purchase order value ${inrCompact(wonValue)}` : ""}.`
      : "No quotations dated in this period.",
  };
  const enquiryAxis = daysBetween(chartSeries.start || isoDay(-29), chartSeries.end || isoDay(0)).length > 31
    ? "Week starting"
    : "Enquiry date";

  return (
    <div className="w-full min-h-screen overflow-y-auto bg-gradient-to-b from-slate-50/70 to-white px-4 sm:px-6 py-6">
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white/95 shadow-sm p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-red-50 ring-1 ring-red-100 border border-red-100/80 shadow-sm">
              <TrendingUp className="w-6 h-6 text-red-600" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Marketing Dashboard</h1>
              <p className="text-sm text-gray-500 mt-0.5">Overview of your marketing activities</p>
            </div>
          </div>
          <div className="relative">
            <button
              onClick={() => setShowNotifications(!showNotifications)}
              className="relative p-2.5 bg-red-50 rounded-xl ring-1 ring-red-100 hover:bg-red-100/80 transition-colors"
            >
              <Bell className="w-6 h-6 text-red-600" />
              {totalNotifications > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs font-semibold rounded-full w-5 h-5 flex items-center justify-center">
                  {totalNotifications}
                </span>
              )}
            </button>
              {showNotifications && (
                <div className="absolute right-0 mt-2 w-80 bg-white rounded-xl shadow-xl border border-slate-200/90 z-50 max-h-96 overflow-y-auto">
                  <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
                    <h3 className="font-semibold text-gray-900">Notifications</h3>
                    <button
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setShowNotifications(false);
                      }}
                      className="p-1 hover:bg-gray-100 rounded"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="p-2">
                    {/* Site Visit Notifications */}
                    {siteVisitNotifications.length > 0 && (
                      <div className="mb-3">
                        <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2 px-2">Site Visits Today</h4>
                        {siteVisitNotifications.map((visit) => (
                          <div
                            key={visit.id}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              navigate('/app/marketing/follow-up-planner', { replace: false });
                              setShowNotifications(false);
                            }}
                            className="p-3 mb-2 bg-yellow-50 border border-yellow-200 rounded-lg hover:bg-yellow-100 transition-colors cursor-pointer"
                          >
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <div className="flex items-center space-x-2">
                                  <Users className="w-4 h-4 text-yellow-600" />
                                  <p className="font-medium text-sm text-gray-900">
                                    {visit.visitor_name || 'Site Visit'}
                                  </p>
                                </div>
                                <p className="text-xs text-gray-600 mt-1">
                                  {visit.company_name || visit.client_name || 'Company'} - Visit scheduled today
                                </p>
                                {visit.site_location && (
                                  <p className="text-xs text-gray-500 mt-1">
                                    Location: {visit.site_location}
                                  </p>
                                )}
                                <p className="text-xs text-yellow-600 mt-2 font-medium">
                                  Click to view in Follow-up Planner →
                                </p>
                              </div>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDismissSiteVisitNotification(visit.id);
                                }}
                                className="ml-2 p-1 hover:bg-yellow-200 rounded"
                              >
                                <X className="w-3 h-3 text-gray-500" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    
                    {/* Revision Notifications */}
                    {revisionNotifications.length > 0 && (
                      <div>
                        {siteVisitNotifications.length > 0 && (
                          <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2 px-2 mt-3">Revision Reminders</h4>
                        )}
                        {revisionNotifications.map((revision) => (
                          <div
                            key={revision.id}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              navigate('/app/marketing/follow-up-planner', { replace: false });
                              setShowNotifications(false);
                            }}
                            className="p-3 mb-2 bg-red-50/80 border border-red-100 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                          >
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <div className="flex items-center space-x-2">
                                  <RefreshCw className="w-4 h-4 text-red-600" />
                                  <p className="font-medium text-sm text-gray-900">
                                    {revision.marketing_quotations?.quotation_number || 'Quotation'}
                                  </p>
                                </div>
                                <p className="text-xs text-gray-600 mt-1">
                                  Revision #{revision.revision_number} due today
                                </p>
                                {revision.remarks && (
                                  <p className="text-xs text-gray-700 mt-1 truncate">
                                    {revision.remarks}
                                  </p>
                                )}
                                {revision.marketing_quotations?.marketing_clients && (
                                  <p className="text-xs text-gray-500 mt-1">
                                    Client: {revision.marketing_quotations.marketing_clients.client_name}
                                  </p>
                                )}
                                <p className="text-xs text-red-700 mt-2 font-medium">
                                  Click to view in Follow-up Planner →
                                </p>
                              </div>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDismissNotification(revision.id);
                                }}
                                className="ml-2 p-1 hover:bg-red-100 rounded"
                              >
                                <X className="w-3 h-3 text-gray-500" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    
                    {totalNotifications === 0 && (
                      <div className="p-4 text-center text-gray-500 text-sm">
                        No notifications
                      </div>
                    )}
                  </div>
                </div>
              )}
          </div>
        </div>
      </div>

      {/* KPI spark tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6 max-w-6xl mx-auto">
        {kpiCards.map((card) => (
          <SparkKpi
            key={card.title}
            label={card.title}
            value={card.value}
            sub={card.subtitle}
            series={
              card.title === "Total enquiries" ? enquiryTrendData.map((row) => row.value)
              : card.title === "Total quotations" ? quotationSpark
              : card.title === "Total clients" ? clientSpark
              : productSpark
            }
            color={card.color}
          />
        ))}
      </div>

      {/* Charts — four equal columns, aligned with the KPI row */}
      <div className="max-w-6xl mx-auto grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6 items-stretch">
        <ChartPanel
          title="Enquiry trend"
          subtitle={loadingCharts ? "Loading enquiries" : `${periodLabel} · enquiries received, from Enquiry master`}
          className="h-full"
          height={240}
        >
          <AreaTrendChart
            data={enquiryTrendData}
            series={[{ key: "value", name: "Enquiries received", color: CHART_SERIES[0] }]}
            height={210}
            yAxisWidth={78}
            xAxisLabel={enquiryAxis}
            yAxisLabel="Number of enquiries"
            yTickFormatter={countTick}
            formatter={(value) => `${value} ${Number(value) === 1 ? "enquiry" : "enquiries"}`}
          />
        </ChartPanel>
        <ChartPanel
          title="Enquiries by status"
          subtitle={loadingCharts ? "Loading enquiries" : `${periodLabel} · share of enquiries by status`}
          className="h-full"
          height={220}
        >
          <DonutChart
            data={statusMixData}
            centerLabel="Enquiries"
            centerValue={enquiryCount}
            height={180}
            formatter={(value) => `${value} ${Number(value) === 1 ? "enquiry" : "enquiries"}`}
          />
        </ChartPanel>
        <ChartPanel title="Enquiries quoted" subtitle={loadingCharts ? "Loading" : `${periodLabel} · share of enquiries that have a quotation`} className="h-full" height={250}>
          <RadialScoreChart
            value={conversionScore.value}
            max={conversionScore.max}
            label={conversionScore.label}
            hint={conversionScore.hint}
            color={CHART_SERIES[1]}
            height={156}
          />
          <p className="mt-1 px-1 text-[11px] leading-snug text-gray-500">{loadingCharts ? "Loading quotations." : conversionScore.hint}</p>
        </ChartPanel>
        <ChartPanel title="Business conversion" subtitle={loadingCharts ? "Loading" : `${periodLabel} · quotations that became a purchase order`} className="h-full" height={250}>
          <RadialScoreChart
            value={businessConversion.value}
            max={businessConversion.max}
            label={businessConversion.label}
            hint={businessConversion.hint}
            color={CHART_SERIES[5]}
            height={156}
          />
          <p className="mt-1 px-1 text-[11px] leading-snug text-gray-500">{loadingCharts ? "Loading purchase orders." : businessConversion.hint}</p>
        </ChartPanel>
      </div>

      <div className="max-w-6xl mx-auto grid grid-cols-1 xl:grid-cols-4 gap-4 items-stretch">
          {/* Navigation Cards — three columns, calendar keeps the fourth */}
          <div className="xl:col-span-3 flex">
            <div className="flex h-full w-full flex-col bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Quick actions</h2>
              <p className="text-xs text-gray-500 mb-3">Click any action to open the relevant marketing page.</p>
              <div className="grid flex-1 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 content-start">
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
                      className="relative h-full min-h-[68px] flex items-center gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-slate-100 transition-colors text-left"
                    >
                      <div className={`p-2 rounded-lg ${card.iconWrap}`}>
                        <Icon className="w-5 h-5" />
                      </div>
                      <span className="font-semibold text-gray-900 text-sm leading-5 pr-2">{card.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Calendar Widget — same height as Quick actions */}
          <div className="flex h-full min-h-0 flex-col bg-white rounded-2xl shadow-sm border border-slate-200/80 p-4 sm:p-5">
            <div className="flex items-center gap-2 mb-2 shrink-0">
              <Calendar className="w-5 h-5 text-red-600" />
              <h2 className="text-base font-semibold text-gray-900">Enquiry Calendar</h2>
            </div>
            <DateRangeCalendar
              compact
              className="min-h-0 flex-1"
              startDate={dateRange.startDate}
              endDate={dateRange.endDate}
              onDateRangeChange={setDateRange}
            />
            {dateRange.startDate && dateRange.endDate ? (
            <div className="mt-2 shrink-0">
              {loadingEnquiries ? (
                  <div className="bg-gradient-to-r from-red-50 to-amber-50 border border-red-100/80 rounded-lg p-3 text-center">
                    <div className="animate-pulse flex items-center justify-center gap-2">
                      <div className="w-2 h-2 bg-red-600 rounded-full"></div>
                      <p className="text-xs text-gray-600">Loading...</p>
                    </div>
                  </div>
                ) : enquiriesInRange.length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="bg-gradient-to-r from-red-50 to-amber-50 border border-red-100 rounded-lg p-2.5 shadow-sm">
                      <p className="text-[10px] text-gray-600 mb-0.5">
                        {formatDateDdMmYyyy(dateRange.startDate)} to {formatDateDdMmYyyy(dateRange.endDate)}
                      </p>
                      <div className="flex items-baseline gap-1.5">
                        <p className="text-lg font-bold text-red-800">{enquiriesInRange.length}</p>
                        <p className="text-[10px] text-gray-600">enquiries</p>
                      </div>
                    </div>
                    
                    <div className="max-h-28 overflow-y-auto space-y-1.5 pr-1" style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(220, 38, 38, 0.45) var(--surface-sunken)' }}>
                      {enquiriesInRange.map((enquiry) => (
                        <div
                          key={enquiry.id}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            navigate(`/app/marketing/enquiry-master?startDate=${dateRange.startDate}&endDate=${dateRange.endDate}`, { replace: false });
                          }}
                          className="bg-white border border-gray-200 rounded-lg p-2.5 cursor-pointer hover:bg-red-50/60 hover:border-red-200 hover:shadow-sm transition-all group active:scale-[0.98]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-1">
                                <p className="text-xs font-bold text-gray-900 truncate group-hover:text-red-800">
                                  {enquiry.enquiry_number}
                                </p>
                                <span className={`px-2 py-0.5 text-[9px] rounded-md font-semibold whitespace-nowrap ${
                                  enquiry.status === 'Converted'
                                    ? 'bg-green-100 text-green-700'
                                    : enquiry.status === 'New'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-gray-100 text-gray-700'
                                }`}>
                                  {enquiry.status === 'Converted' ? 'Converted' : enquiry.status}
                                </span>
                              </div>
                              <p className="text-[11px] font-medium text-gray-700 truncate mb-0.5">
                                {enquiry.marketing_clients?.client_name || 'No Client'}
                              </p>
                              <p className="text-[10px] text-gray-500">
                                {formatDateDdMmYyyy(enquiry.enquiry_date)}
                              </p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                    
                    <button
                      onClick={handleViewAllEnquiries}
                      className="w-full px-3 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 active:bg-red-800 transition-colors text-xs font-semibold shadow-sm"
                    >
                      View All in Enquiry Master
                    </button>
                  </div>
                ) : (
                  <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                    <p className="text-xs text-gray-600 text-center">
                      No enquiries found from {formatDateDdMmYyyy(dateRange.startDate)} to {formatDateDdMmYyyy(dateRange.endDate)}
                    </p>
                  </div>
                )}
            </div>
            ) : null}
          </div>
        </div>
    </div>
  );
};

export default MarketingDashboard;

