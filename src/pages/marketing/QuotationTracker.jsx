import React, { useState, useEffect, useRef } from 'react';
import { formatDateDdMmYyyy } from '../../utils/dateDisplay';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import CostingSheet from './components/CostingSheet';
import QuotationForm from './components/QuotationForm';
import CostingSheetForm from './components/CostingSheetForm';
import InternalQuotationFormModal from './components/InternalQuotationFormModal';
import ExcelCostingSheet from './components/ExcelCostingSheet';
import { X, Plus, Edit2, Trash2, MoreVertical, Download, Eye, FileText, Save, FileDown, Search, RefreshCw, History, ChevronDown } from 'lucide-react';
import { exportToExcel } from './utils/excelExport';
import {
  buildLatestCostingMap,
  calcFinalAmountFromCostingData,
  itemNamesFromCostingData,
} from './utils/marketingQuotationUtils';
import { workingCostSheetLabel } from './utils/workingCostSheets';
import WorkingCostSheetFilter from './components/WorkingCostSheetFilter';
import jsPDF from 'jspdf';
import { INDUS_LOGO_SRC } from '../../constants/branding.js';;
import FormDateInput from "../../components/FormDateInput";
import { toast } from '../../lib/toast';
import { PageTaskHeader, PageShell, PrimaryButton, SecondaryButton } from '../../components/erpUi';
import { confirmDialog } from "../../lib/dialog";
import { SortableTh, sortRows } from "./components/tableSort";

function ItemNameMenu({ names }) {
  const buttonRef = useRef(null);
  const panelRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 260 });

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (buttonRef.current?.contains(event.target) || panelRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!names?.length) {
    return <span className="text-xs text-gray-400">-</span>;
  }

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.max(rect.width, 260);
      const panelHeight = Math.min(names.length * 44 + 36, 280);
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow < panelHeight + 12
        ? Math.max(8, rect.top - panelHeight - 6)
        : rect.bottom + 6;
      const left = Math.min(rect.left, window.innerWidth - width - 12);
      setPos({ top, left: Math.max(8, left), width });
    }
    setOpen((current) => !current);
  };

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        onClick={openMenu}
        className="flex w-full min-w-[190px] max-w-[250px] items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-left text-[11px] leading-snug text-gray-800 hover:border-rose-300 hover:bg-rose-100/70"
        title={names.length > 1 ? `${names.length} items` : names[0]}
      >
        <span className="min-w-0 flex-1">
          <span className="block overflow-hidden" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }}>
            {names[0]}
          </span>
          {names.length > 1 && (
            <span className="mt-0.5 block text-[10px] font-semibold text-rose-700">{names.length} items</span>
          )}
        </span>
        <ChevronDown className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div
          ref={panelRef}
          className="fixed z-[80] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl"
          style={{ top: pos.top, left: pos.left, width: pos.width }}
        >
          <div className="border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {names.length} item{names.length === 1 ? '' : 's'}
          </div>
          <div className="max-h-60 overflow-y-auto">
            {names.map((name, index) => (
              <div key={`${name}-${index}`} className="border-b border-slate-100 px-3 py-2 text-xs leading-snug text-slate-800 last:border-b-0">
                <span className="mr-2 text-[10px] font-semibold tabular-nums text-slate-400">{index + 1}.</span>
                {name}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function baseQuotationNumber(quotationNumber) {
  return String(quotationNumber || '').split('/R')[0];
}

function indexPurchaseOrders(allQuotations, contracts) {
  const byId = new Map();
  (contracts || []).forEach((contract) => {
    if (contract?.quotation_id && !byId.has(contract.quotation_id)) {
      byId.set(contract.quotation_id, contract);
    }
  });
  const byBase = new Map();
  (allQuotations || []).forEach((quotation) => {
    const contract = byId.get(quotation.id);
    if (!contract) return;
    const base = baseQuotationNumber(quotation.quotation_number);
    if (base && !byBase.has(base)) byBase.set(base, contract);
  });
  return { byId, byBase };
}

function purchaseOrderForQuotation(quotation, index) {
  if (!quotation || !index) return null;
  return index.byId.get(quotation.id)
    || index.byBase.get(baseQuotationNumber(quotation.quotation_number))
    || null;
}

function quotationMatchesSearch(quotation, searchQuery) {
  if (!searchQuery) return true;
  const query = searchQuery.toLowerCase();
  const quotationNumber = quotation.quotation_number?.toLowerCase() || '';
  const clientName = quotation.marketing_clients?.client_name?.toLowerCase() || '';
  const enquiryNumber = quotation.marketing_enquiries?.enquiry_number?.toLowerCase() || '';
  const sheetLabel = workingCostSheetLabel(quotation.marketing_enquiries?.cost_sheet_type).toLowerCase();
  const itemNames = (quotation.itemNames || []).join(' ').toLowerCase();
  const poRef = `${quotation.purchaseOrder?.po_number || ''} ${quotation.purchaseOrder?.contract_number || ''}`.toLowerCase();
  return quotationNumber.includes(query)
    || clientName.includes(query)
    || enquiryNumber.includes(query)
    || sheetLabel.includes(query)
    || itemNames.includes(query)
    || poRef.includes(query);
}

function QuotationConvertButton({ converted, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={converted
        ? 'inline-flex items-center justify-center rounded-md border border-gray-300 bg-gray-200 px-2.5 py-1 text-[11px] font-semibold text-gray-600 hover:bg-gray-300'
        : 'inline-flex items-center justify-center rounded-md bg-purple-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-purple-700'}
    >
      {converted ? 'Converted' : 'Convert'}
    </button>
  );
}

const DropdownMenu = ({ buttonId, quotation, onView, onEdit, onDownloadPDF, onDelete, onRevision, onConvertToPo, hasRevisions, convertedToPurchaseOrder }) => {
  const menuRef = useRef(null);

  useEffect(() => {
    const positionMenu = () => {
      const button = document.getElementById(buttonId);
      const menu = menuRef.current;
      
      if (!button || !menu) return;

      // Use requestAnimationFrame to ensure DOM is ready
      requestAnimationFrame(() => {
        const btnRect = button.getBoundingClientRect();
        const viewportHeight = window.innerHeight;
        const viewportWidth = window.innerWidth;
        
        // Get menu dimensions
        const menuHeight = menu.scrollHeight || 300;
        const menuWidth = menu.offsetWidth || 200;
        
        // Calculate available space
        const spaceBelow = viewportHeight - btnRect.bottom;
        const spaceAbove = btnRect.top;
        const spaceRight = viewportWidth - btnRect.right;
        
        // Calculate position
        let top = btnRect.bottom + 8;
        let left = btnRect.right - menuWidth;
        
        // Adjust vertical position if not enough space below
        if (spaceBelow < menuHeight && spaceAbove > menuHeight) {
          top = btnRect.top - menuHeight - 8;
        } else if (spaceBelow < menuHeight) {
          // If neither side has enough space, limit height and show below
          top = btnRect.bottom + 8;
        }
        
        // Adjust horizontal position if needed
        if (spaceRight < menuWidth) {
          left = btnRect.right - menuWidth;
        }
        if (left < 8) {
          left = 8;
        }
        
        // Ensure menu doesn't go off screen
        if (top + menuHeight > viewportHeight) {
          top = Math.max(8, viewportHeight - menuHeight - 8);
        }
        if (top < 8) {
          top = 8;
        }
        
        // Apply position
        menu.style.top = `${top}px`;
        menu.style.left = `${left}px`;
        menu.style.right = 'auto';
      });
    };

    // Position on mount with a small delay to ensure DOM is ready
    const timeoutId = setTimeout(positionMenu, 10);
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);
    
    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
    };
  }, [buttonId]);

  return (
    <div 
      ref={menuRef}
      className="fixed bg-white rounded-lg shadow-xl border border-gray-200 z-50"
      style={{ 
        minWidth: '200px',
        width: 'max-content',
        maxHeight: '320px',
      }}
    >
      <div 
        className="py-1 overflow-y-auto custom-scrollbar"
        style={{ 
          maxHeight: '320px',
        }}
      >
        <button
          onClick={(e) => {
            e.stopPropagation();
            onView();
          }}
          className="flex items-center space-x-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 text-left transition-all duration-150 whitespace-nowrap group"
        >
          <Eye className="w-4 h-4 flex-shrink-0 text-gray-500 group-hover:text-purple-600 transition-colors" />
          <span className="flex-1 font-medium">View</span>
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          className="flex items-center space-x-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 text-left transition-all duration-150 whitespace-nowrap group"
        >
          <Edit2 className="w-4 h-4 flex-shrink-0 text-gray-500 group-hover:text-purple-600 transition-colors" />
          <span className="flex-1 font-medium">Edit</span>
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDownloadPDF();
          }}
          className="flex items-center space-x-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 text-left transition-all duration-150 whitespace-nowrap group"
        >
          <FileDown className="w-4 h-4 flex-shrink-0 text-gray-500 group-hover:text-purple-600 transition-colors" />
          <span className="flex-1 font-medium">Download PDF</span>
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onRevision();
          }}
          className="flex items-center space-x-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 text-left transition-all duration-150 whitespace-nowrap group"
        >
          <RefreshCw className="w-4 h-4 flex-shrink-0 text-gray-500 group-hover:text-purple-600 transition-colors" />
          <span className="flex-1 font-medium">{hasRevisions ? 'Add Revision' : 'Revision'}</span>
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onConvertToPo();
          }}
          className="flex items-center space-x-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 text-left transition-all duration-150 whitespace-nowrap group"
        >
          <FileText className="w-4 h-4 flex-shrink-0 text-gray-500 group-hover:text-purple-600 transition-colors" />
          <span className="flex-1 font-medium">{convertedToPurchaseOrder ? 'View Purchase Order' : 'Convert'}</span>
        </button>
        <div className="border-t border-gray-200 my-1"></div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="flex items-center space-x-3 w-full px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 text-left transition-all duration-150 whitespace-nowrap group"
        >
          <Trash2 className="w-4 h-4 flex-shrink-0 text-red-600 group-hover:text-red-700 transition-colors" />
          <span className="flex-1 font-medium">Delete</span>
        </button>
      </div>
    </div>
  );
};

const QuotationTracker = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const enquiryId = searchParams.get('enquiry_id');
  
  const [quotations, setQuotations] = useState([]);
  const [quotationsWithRevisionCount, setQuotationsWithRevisionCount] = useState([]);
  const [enquiries, setEnquiries] = useState([]);
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showCostingForm, setShowCostingForm] = useState(false);
  const [showInternalForm, setShowInternalForm] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingQuotation, setViewingQuotation] = useState(null);
  const [editingQuotation, setEditingQuotation] = useState(null);
  const [activeTab, setActiveTab] = useState('list');
  const [selectedQuotation, setSelectedQuotation] = useState(null);
  const [menuOpen, setMenuOpen] = useState(null);
  const [approvedQuotations, setApprovedQuotations] = useState([]);
  const [quotationsWithCosting, setQuotationsWithCosting] = useState([]);
  const [loadingCosting, setLoadingCosting] = useState(false);
  const [loadingInternal, setLoadingInternal] = useState(false);
  const [costingQuotations, setCostingQuotations] = useState([]);
  const [costingSheets, setCostingSheets] = useState([]);
  const [selectedQuotationId, setSelectedQuotationId] = useState('');
  const [selectedQuotationIdForEditor, setSelectedQuotationIdForEditor] = useState(null);
  const [showCostingSheetEditor, setShowCostingSheetEditor] = useState(false);
  const [isCostingSheetViewMode, setIsCostingSheetViewMode] = useState(false);
  const [showNewCostingSheetForm, setShowNewCostingSheetForm] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [tableSort, setTableSort] = useState({ key: "", dir: "asc" });
  const [pendingSort, setPendingSort] = useState({ key: "", dir: "asc" });
  const [convertedSort, setConvertedSort] = useState({ key: "", dir: "asc" });
  const [costingSort, setCostingSort] = useState({ key: "", dir: "asc" });
  const [internalSort, setInternalSort] = useState({ key: "", dir: "asc" });
  const [quotationSheetFilter, setQuotationSheetFilter] = useState('');
  const [costingSearchQuery, setCostingSearchQuery] = useState('');
  const [costingSheetFilter, setCostingSheetFilter] = useState('');
  const [internalSearchQuery, setInternalSearchQuery] = useState('');
  const [followUpSearchQuery, setFollowUpSearchQuery] = useState('');
  const [followUpSheetFilter, setFollowUpSheetFilter] = useState('');
  const [followUpList, setFollowUpList] = useState('pending');
  const [savingFollowUpId, setSavingFollowUpId] = useState('');
  const [showRevisionModal, setShowRevisionModal] = useState(false);
  const [selectedQuotationForRevision, setSelectedQuotationForRevision] = useState(null);
  const [revisionHistory, setRevisionHistory] = useState([]);
  const [showRevisionHistory, setShowRevisionHistory] = useState(false);
  const [revisionFormData, setRevisionFormData] = useState({
    upcoming_date: new Date().toISOString().split('T')[0],
    remarks: '',
    status: 'Pending',
  });
  const [revisionCostingSheetId, setRevisionCostingSheetId] = useState(null);
  const [revisionQuotationId, setRevisionQuotationId] = useState(null);
  
  const [formData, setFormData] = useState({
    enquiry_id: enquiryId || '',
    client_id: '',
    quotation_date: new Date().toISOString().split('T')[0],
    valid_until: '',
    revision_number: 1,
    gst_type: 'IGST',
    gst_percentage: 18,
    payment_terms: '',
    terms_and_conditions: '',
    status: 'Draft',
    assigned_to: '',
  });

  const [quotationItems, setQuotationItems] = useState([]);
  const [costingTotal, setCostingTotal] = useState(0);

  useEffect(() => {
    fetchQuotations();
    if (enquiryId) {
      fetchEnquiryData(enquiryId).then(() => {
        setShowForm(true);
      });
    }
  }, [enquiryId]);

  useEffect(() => {
    if (showForm && enquiries.length === 0) fetchEnquiries();
    if (showForm && clients.length === 0) fetchClients();
  }, [showForm]);

  // Auto-fetch enquiry data when enquiry_id is present
  const fetchEnquiryData = async (enquiryId) => {
    try {
      // Validate enquiryId
      if (!enquiryId) {
        console.warn('No enquiry ID provided');
        return;
      }

      // Validate UUID format (basic check)
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(enquiryId)) {
        console.error('Invalid enquiry ID format:', enquiryId);
        return;
      }

      const { data: enquiry, error } = await supabase
        .from('marketing_enquiries')
        .select('id, enquiry_number, client_id')
        .eq('id', enquiryId)
        .single();

      if (error) {
        // Log detailed error information
        console.error('Error fetching enquiry data:', {
          message: error.message,
          code: error.code,
          details: error.details,
          hint: error.hint,
          enquiryId: enquiryId
        });
        return;
      }

      if (enquiry) {
        // Auto-populate client_id from enquiry
        setFormData(prev => ({
          ...prev,
          enquiry_id: enquiry.id,
          client_id: enquiry.client_id || prev.client_id,
        }));
      } else {
        console.warn('Enquiry not found for ID:', enquiryId);
      }
    } catch (error) {
      // Log detailed error information
      console.error('Error fetching enquiry data:', {
        message: error?.message || 'Unknown error',
        stack: error?.stack,
        enquiryId: enquiryId
      });
    }
  };

  useEffect(() => {
    if (activeTab === 'costing') {
      fetchCostingQuotations();
      fetchCostingSheets();
    } else if (activeTab === 'internal') {
      fetchQuotationsWithCosting();
    }
  }, [activeTab, selectedQuotationId]);

  const fetchQuotations = async () => {
    try {
      setLoading(true);
      const quotationSelect = (withSheetType, withFollowUp = true) => `
          id,
          quotation_number,
          enquiry_id,
          client_id,
          quotation_date,
          valid_until,
          revision_number,
          gst_type,
          gst_percentage,
          total_amount,
          gst_amount,
          final_amount,
          payment_terms,
          terms_and_conditions,
          status,
          ${withFollowUp ? 'follow_up_date,' : ''}
          assigned_to,
          subject_title,
          subject,
          created_at,
          updated_at,
          marketing_enquiries:enquiry_id (id, enquiry_number${withSheetType ? ', cost_sheet_type' : ''}),
          marketing_clients:client_id (id, client_name, contact_email)
        `;
      let withSheetType = true;
      let withFollowUp = true;
      let { data, error } = await supabase
        .from('marketing_quotations')
        .select(quotationSelect(withSheetType, withFollowUp))
        .order('created_at', { ascending: false });

      if (error && String(error.message || '').includes('cost_sheet_type')) {
        withSheetType = false;
        ({ data, error } = await supabase
          .from('marketing_quotations')
          .select(quotationSelect(withSheetType, withFollowUp))
          .order('created_at', { ascending: false }));
      }

      if (error && String(error.message || '').includes('follow_up_date')) {
        withFollowUp = false;
        ({ data, error } = await supabase
          .from('marketing_quotations')
          .select(quotationSelect(withSheetType, withFollowUp))
          .order('created_at', { ascending: false }));
      }

      if (error) throw error;
      
      // Filter to show only one quotation per base number (latest revision)
      // Group by base quotation number and keep only the latest revision
      const quotationMap = new Map();
      
      (data || []).forEach(quotation => {
        // Extract base number (everything before /R)
        const baseNumber = quotation.quotation_number.split('/R')[0];
        const existing = quotationMap.get(baseNumber);
        
        if (!existing) {
          quotationMap.set(baseNumber, quotation);
        } else {
          // Compare revision numbers - keep the one with higher revision
          const getRevisionNumber = (qNum) => {
            if (!qNum.includes('/R')) return 0;
            const parts = qNum.split('/R');
            return parseInt(parts[1]) || 0;
          };
          
          const currentRevision = getRevisionNumber(quotation.quotation_number);
          const existingRevision = getRevisionNumber(existing.quotation_number);
          
          // Keep the quotation with higher revision number, or if same, keep the one with later updated_at
          if (currentRevision > existingRevision) {
            quotationMap.set(baseNumber, quotation);
          } else if (currentRevision === existingRevision) {
            const currentDate = new Date(quotation.updated_at || quotation.created_at);
            const existingDate = new Date(existing.updated_at || existing.created_at);
            if (currentDate > existingDate) {
              quotationMap.set(baseNumber, quotation);
            }
          }
        }
      });
      
      const uniqueQuotations = Array.from(quotationMap.values());

      const baseIds = uniqueQuotations.map((q) => q.id);

      // Prefer live costing-sheet totals so tracker table stays in sync after sheet edits
      let costingByQuotation = new Map();
      if (baseIds.length > 0) {
        const { data: costingSheets } = await supabase
          .from('marketing_costing_sheets')
          .select('id, quotation_id, total_price, costing_data, updated_at, created_at')
          .in('quotation_id', baseIds)
          .order('updated_at', { ascending: false });
        costingByQuotation = buildLatestCostingMap(costingSheets || []);
      }

      const itemsByQuotation = new Map();
      if (baseIds.length > 0) {
        const { data: itemRows } = await supabase
          .from('marketing_quotation_items')
          .select('quotation_id, item_description, item_order')
          .in('quotation_id', baseIds)
          .order('item_order', { ascending: true });
        (itemRows || []).forEach((row) => {
          const name = String(row.item_description || '').trim();
          if (!name || name === 'Total from Costing Sheet') return;
          const list = itemsByQuotation.get(row.quotation_id) || [];
          list.push(name);
          itemsByQuotation.set(row.quotation_id, list);
        });
      }

      const revisionCountMap = {};
      if (baseIds.length > 0) {
        const { data: revisionRows } = await supabase
          .from('marketing_quotation_revisions')
          .select('quotation_id')
          .in('quotation_id', baseIds);

        (revisionRows || []).forEach((row) => {
          revisionCountMap[row.quotation_id] = (revisionCountMap[row.quotation_id] || 0) + 1;
        });
      }

      const quotationsWithSheetAmounts = uniqueQuotations.map((quotation) => {
        const sheet = costingByQuotation.get(quotation.id);
        const fromSheet = itemNamesFromCostingData(sheet?.costing_data);
        const itemNames = fromSheet.length ? fromSheet : (itemsByQuotation.get(quotation.id) || []);
        if (!sheet) return { ...quotation, itemNames };

        const fromJson = calcFinalAmountFromCostingData(sheet.costing_data);
        const fromPrice = parseFloat(sheet.total_price || 0) || 0;
        const sheetTotal = fromJson > 0 ? fromJson : fromPrice;
        if (sheetTotal <= 0) return { ...quotation, itemNames };

        return {
          ...quotation,
          itemNames,
          final_amount: sheetTotal,
          // Keep net/gst coherent when sheet has a total (net unknown → leave existing unless final was wrong)
          total_amount: parseFloat(quotation.total_amount || 0) > 0
            ? quotation.total_amount
            : sheetTotal,
        };
      });

      let contracts = [];
      const { data: contractRows, error: contractError } = await supabase
        .from('marketing_contracts')
        .select('id, quotation_id, po_number, contract_number, po_date');
      if (!contractError) contracts = contractRows || [];
      const purchaseOrderIndex = indexPurchaseOrders(data || [], contracts);

      const quotationsWithCounts = quotationsWithSheetAmounts.map((quotation) => {
        const count = revisionCountMap[quotation.id] || 0;
        const purchaseOrder = purchaseOrderForQuotation(quotation, purchaseOrderIndex);
        return {
          ...quotation,
          revisionCount: count,
          hasRevisions: count > 0,
          purchaseOrder,
          convertedToPurchaseOrder: Boolean(purchaseOrder),
        };
      });
      
      setQuotations(quotationsWithCounts);
      setQuotationsWithRevisionCount(quotationsWithCounts);
      setLoading(false);
    } catch (error) {
      console.error('Error fetching quotations:', error);
      setLoading(false);
    }
  };

  const fetchEnquiries = async () => {
    try {
      const { data } = await supabase
        .from('marketing_enquiries')
        .select('id, enquiry_number, client_id')
        .order('created_at', { ascending: false });
      setEnquiries(data || []);
    } catch (error) {
      console.error('Error fetching enquiries:', error);
    }
  };

  const fetchClients = async () => {
    try {
      const { data } = await supabase
        .from('marketing_clients')
        .select('id, client_name')
        .order('client_name');
      setClients(data || []);
    } catch (error) {
      console.error('Error fetching clients:', error);
    }
  };

  const fetchCostingQuotations = async () => {
    try {
      const { data, error } = await supabase
        .from('marketing_quotations')
        .select('id, quotation_number, client_id, enquiry_id')
        .order('created_at', { ascending: false });
      
      if (error) throw error;
      setCostingQuotations(data || []);
    } catch (error) {
      console.error('Error fetching quotations:', error);
    }
  };

  const fetchCostingSheets = async () => {
    try {
      setLoadingCosting(true);
      
      const sheetSelect = (withSheetType) => `
          id,
          quotation_id,
          total_price,
          quantity,
          unit_price,
          created_at,
          updated_at,
          marketing_quotations:quotation_id (
            id,
            quotation_number,
            client_id,
            enquiry_id,
          marketing_clients:client_id (id, client_name),
          marketing_enquiries:enquiry_id (id, enquiry_number${withSheetType ? ', cost_sheet_type' : ''})
          )
        `;

      let { data, error } = await supabase
        .from('marketing_costing_sheets')
        .select(sheetSelect(true))
        .order('updated_at', { ascending: false });

      if (error && String(error.message || '').includes('cost_sheet_type')) {
        ({ data, error } = await supabase
          .from('marketing_costing_sheets')
          .select(sheetSelect(false))
          .order('updated_at', { ascending: false }));
      }

      if (error) {
        console.error('Error fetching costing sheets:', error);
        throw error;
      }

      // De-duplicate: keep only latest costing sheet per base quotation number (prefer highest revision)
      const getBaseNumber = (qNum) => (qNum ? qNum.split('/R')[0] : '');
      const getRevisionNumber = (qNum) => {
        if (!qNum || !qNum.includes('/R')) return 0;
        const parts = qNum.split('/R');
        return parseInt(parts[1]) || 0;
      };

      const latestByBase = new Map();
      (data || []).forEach((sheet) => {
        const qNum = sheet?.marketing_quotations?.quotation_number;
        if (!qNum) return;
        const base = getBaseNumber(qNum);
        const existing = latestByBase.get(base);
        if (!existing) {
          latestByBase.set(base, sheet);
          return;
        }
        const curRev = getRevisionNumber(qNum);
        const exRev = getRevisionNumber(existing?.marketing_quotations?.quotation_number);
        if (curRev > exRev) {
          latestByBase.set(base, sheet);
          return;
        }
        if (curRev === exRev) {
          const curDate = new Date(sheet.updated_at || sheet.created_at);
          const exDate = new Date(existing.updated_at || existing.created_at);
          if (curDate > exDate) latestByBase.set(base, sheet);
        }
      });
      setCostingSheets(Array.from(latestByBase.values()));
      setLoadingCosting(false);
    } catch (error) {
      console.error('Error fetching costing sheets:', error);
      setCostingSheets([]);
      setLoadingCosting(false);
    }
  };

  const fetchQuotationsWithCosting = async () => {
    try {
      setLoadingInternal(true);
      const { data: quotationsData, error: quotationsError } = await supabase
        .from('marketing_quotations')
        .select(`
          id,
          quotation_number,
          client_id,
          enquiry_id,
          status,
          final_amount,
          subject_title,
          subject,
          created_at,
          updated_at,
          marketing_clients:client_id (id, client_name, contact_email, contact_number, city, state, country),
          marketing_enquiries:enquiry_id (id, enquiry_number)
        `)
        .eq('status', 'Sent')
        .order('created_at', { ascending: false });

      if (quotationsError) throw quotationsError;

      const quotationIds = (quotationsData || []).map((q) => q.id);
      let costingMap = new Map();
      if (quotationIds.length > 0) {
        const { data: costingSheets } = await supabase
          .from('marketing_costing_sheets')
          .select('quotation_id, total_price, created_at, updated_at')
          .in('quotation_id', quotationIds)
          .order('updated_at', { ascending: false });
        costingMap = buildLatestCostingMap(costingSheets || []);
      }

      const quotationsWithCosting = (quotationsData || []).map((quotation) => {
        const costingRow = costingMap.get(quotation.id) || null;
        const sheetTotal = parseFloat(costingRow?.total_price || 0);
        const finalAmount = sheetTotal > 0
          ? sheetTotal
          : parseFloat(quotation.final_amount || 0);

        const hasInternalData = quotation.subject_title || quotation.subject;
        const internalQuotationCreatedDate = hasInternalData && quotation.updated_at
          ? quotation.updated_at
          : null;

        return {
          ...quotation,
          hasCosting: costingRow !== null,
          hasInternalQuotation: hasInternalData,
          finalAmount,
          internalQuotationCreatedDate,
        };
      });


      // Show all quotations with costing (latest only, no duplicates by base quotation number)
      const withCostingOnly = quotationsWithCosting.filter(q => q.hasCosting);

      const byBaseNumber = new Map();
      const getBaseNumber = (qNum) => (qNum ? qNum.split('/R')[0] : '');
      const getRevisionNumber = (qNum) => {
        if (!qNum || !qNum.includes('/R')) return 0;
        const parts = qNum.split('/R');
        return parseInt(parts[1]) || 0;
      };

      withCostingOnly.forEach((q) => {
        const base = getBaseNumber(q.quotation_number);
        const existing = byBaseNumber.get(base);
        if (!existing) {
          byBaseNumber.set(base, q);
          return;
        }
        const curRev = getRevisionNumber(q.quotation_number);
        const exRev = getRevisionNumber(existing.quotation_number);
        if (curRev > exRev) {
          byBaseNumber.set(base, q);
          return;
        }
        if (curRev === exRev) {
          const curDate = new Date(q.updated_at || q.created_at);
          const exDate = new Date(existing.updated_at || existing.created_at);
          if (curDate > exDate) byBaseNumber.set(base, q);
        }
      });

      setQuotationsWithCosting(Array.from(byBaseNumber.values()));
      setLoadingInternal(false);
    } catch (error) {
      console.error('Error fetching quotations:', error);
      setLoadingInternal(false);
    }
  };

  const fetchQuotationItems = async (quotationId) => {
    try {
      const { data } = await supabase
        .from('marketing_quotation_items')
        .select('*')
        .eq('quotation_id', quotationId)
        .order('item_order', { ascending: true });
      setQuotationItems(data || []);
    } catch (error) {
      console.error('Error fetching quotation items:', error);
    }
  };

  // Generate unique quotation number - always uses MAX number for year (never reuses deleted numbers)
  const generateQuotationNumber = async (retryCount = 0, lastAttemptedNumber = null) => {
    try {
      const currentYear = new Date().getFullYear();
      let quotationNumber;
      
      // If we're retrying after a duplicate, increment from the last attempted number
      if (lastAttemptedNumber && retryCount > 0) {
        const parts = lastAttemptedNumber.split('/');
        if (parts.length >= 3) {
          const year = parts[1] || currentYear;
          const num = parseInt(parts[2], 10);
          if (!isNaN(num)) {
            quotationNumber = `QT/${year}/${String(num + 1).padStart(4, '0')}`;
          } else {
            quotationNumber = `QT/${year}/0001`;
          }
        } else {
          quotationNumber = `QT/${currentYear}/0001`;
        }
      } else {
        // First attempt - get ALL quotations for current year and find MAXIMUM number
        // This ensures we never reuse numbers even if quotations are deleted
        const { data: allQuotations, error: fetchError } = await supabase
          .from('marketing_quotations')
          .select('quotation_number')
          .like('quotation_number', `QT/${currentYear}/%`);

        // Handle error
        if (fetchError && fetchError.code !== 'PGRST116') {
          console.error('Error fetching quotations:', fetchError);
        }

        let maxNumber = 0;
        if (allQuotations && allQuotations.length > 0) {
          // Extract numeric part from each quotation number and find maximum
          allQuotations.forEach(quote => {
            if (quote.quotation_number) {
              const parts = quote.quotation_number.split('/');
              if (parts.length >= 3) {
                // Extract base number (before /R if revision exists)
                const baseNumber = parts[2].split('/R')[0];
                const num = parseInt(baseNumber, 10);
                if (!isNaN(num) && num > maxNumber) {
                  maxNumber = num;
                }
              }
            }
          });
        }

        // Generate next number from maximum
        quotationNumber = `QT/${currentYear}/${String(maxNumber + 1).padStart(4, '0')}`;
      }

      // Check if this quotation number already exists (handle race conditions)
      const { data: existing, error: checkError } = await supabase
        .from('marketing_quotations')
        .select('id')
        .eq('quotation_number', quotationNumber)
        .maybeSingle();

      // If error checking (and it's not "not found"), log but continue
      if (checkError && checkError.code !== 'PGRST116') {
        console.error('Error checking existing quotation:', checkError);
      }

      // If duplicate found and we haven't exceeded retry limit, increment and try again
      if (existing && retryCount < 20) {
        await new Promise(resolve => setTimeout(resolve, 100));
        return generateQuotationNumber(retryCount + 1, quotationNumber);
      }

      return quotationNumber;
    } catch (error) {
      console.error('Error generating quotation number:', error);
      // Fallback to default with timestamp to ensure uniqueness
      const currentYear = new Date().getFullYear();
      const timestamp = Date.now().toString().slice(-4);
      return `QT/${currentYear}/${timestamp}`;
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      const { data: { user } } = await supabase.auth.getUser();
      
      // Generate unique quotation number with retry mechanism
      let quotationNumber;
      if (editingQuotation) {
        quotationNumber = editingQuotation.quotation_number;
      } else {
        quotationNumber = await generateQuotationNumber();
      }

      // Calculate amounts
      const subtotal = costingTotal || quotationItems.reduce((sum, item) => sum + (parseFloat(item.total_amount) || 0), 0);
      const gstAmount = (subtotal * parseFloat(formData.gst_percentage)) / 100;
      const finalAmount = subtotal + gstAmount;

      const submitData = {
        ...formData,
        quotation_number: quotationNumber,
        total_amount: subtotal,
        gst_amount: gstAmount,
        final_amount: finalAmount,
        client_id: formData.client_id || null,
        enquiry_id: formData.enquiry_id || null,
        assigned_to: formData.assigned_to || null,
        // Convert empty date strings to null
        quotation_date: formData.quotation_date || null,
        valid_until: formData.valid_until || null,
      };

      let quotationId;
      if (editingQuotation) {
        const { data, error } = await supabase
          .from('marketing_quotations')
          .update({
            ...submitData,
            updated_by: user.id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', editingQuotation.id)
          .select()
          .single();

        if (error) {
          if (error.message.includes('duplicate key') || error.message.includes('unique constraint')) {
            toast.warning('Error: This quotation number already exists. Please refresh and try again.');
            return;
          }
          throw error;
        }
        quotationId = data.id;
      } else {
        // Try to insert with retry mechanism for duplicate key errors
        let insertAttempts = 0;
        let insertSuccess = false;
        
        while (insertAttempts < 3 && !insertSuccess) {
          try {
            const { data, error } = await supabase
              .from('marketing_quotations')
              .insert([{
                ...submitData,
                quotation_number: quotationNumber,
                created_by: user.id,
                updated_by: user.id,
              }])
              .select()
              .single();

            if (error) {
              if (error.message.includes('duplicate key') || error.message.includes('unique constraint') || error.code === '23505') {
                // Increment from current quotation number and retry
                const parts = quotationNumber.split('/');
                if (parts.length >= 3) {
                  const year = parts[1] || new Date().getFullYear();
                  const num = parseInt(parts[2], 10);
                  if (!isNaN(num)) {
                    quotationNumber = `QT/${year}/${String(num + 1).padStart(4, '0')}`;
                  } else {
                    quotationNumber = await generateQuotationNumber(insertAttempts, quotationNumber);
                  }
                } else {
                  quotationNumber = await generateQuotationNumber(insertAttempts, quotationNumber);
                }
                submitData.quotation_number = quotationNumber;
                insertAttempts++;
                await new Promise(resolve => setTimeout(resolve, 200));
                continue;
              }
              throw error;
            }
            
            quotationId = data.id;
            insertSuccess = true;

            // Mark enquiry as converted only after successful quotation creation
            if (formData.enquiry_id) {
              await supabase
                .from('marketing_enquiries')
                .update({ 
                  is_converted_to_quotation: true, 
                  converted_quotation_id: quotationId,
                  status: 'Converted',
                  updated_by: user.id,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', formData.enquiry_id);
            }
          } catch (insertError) {
            if (insertError.message.includes('duplicate key') || insertError.message.includes('unique constraint') || insertError.code === '23505') {
              if (insertAttempts < 10) {
                // Increment from current quotation number
                const parts = quotationNumber.split('/');
                if (parts.length >= 3) {
                  const year = parts[1] || new Date().getFullYear();
                  const num = parseInt(parts[2], 10);
                  if (!isNaN(num)) {
                    quotationNumber = `QT/${year}/${String(num + 1).padStart(4, '0')}`;
                  } else {
                    quotationNumber = await generateQuotationNumber(insertAttempts, quotationNumber);
                  }
                } else {
                  quotationNumber = await generateQuotationNumber(insertAttempts, quotationNumber);
                }
                submitData.quotation_number = quotationNumber;
                insertAttempts++;
                await new Promise(resolve => setTimeout(resolve, 200));
                continue;
              } else {
                throw new Error(`Unable to generate unique quotation number after ${insertAttempts + 1} attempts. Please try again.`);
              }
            }
            throw insertError;
          }
        }

        if (!insertSuccess) {
          throw new Error('Failed to create quotation after multiple attempts. Please try again.');
        }
      }

      // Save quotation items from costing sheet (replace existing rows)
      if (costingTotal > 0) {
        await supabase
          .from('marketing_quotation_items')
          .delete()
          .eq('quotation_id', quotationId);

        await supabase
          .from('marketing_quotation_items')
          .insert([{
            quotation_id: quotationId,
            item_description: 'Total from Costing Sheet',
            quantity: 1,
            unit_price: costingTotal,
            total_amount: costingTotal,
            item_order: 0,
          }]);
      }

      setShowForm(false);
      setEditingQuotation(null);
      setFormData({
        enquiry_id: '',
        client_id: '',
        quotation_date: new Date().toISOString().split('T')[0],
        valid_until: '',
        revision_number: 1,
        gst_type: 'IGST',
        gst_percentage: 18,
        payment_terms: '',
        terms_and_conditions: '',
        status: 'Draft',
        assigned_to: '',
      });
      setCostingTotal(0);
      fetchQuotations();
      fetchEnquiries(); // Refresh enquiries list
      
      // Clear URL parameter after successful creation
      if (enquiryId) {
        navigate('/app/marketing/quotation-tracker', { replace: true });
      }
    } catch (error) {
      console.error('Error saving quotation:', error);
      const errorMessage = error.message || 'An unknown error occurred';
      toast.error(`Error saving quotation: ${errorMessage}`);
    }
  };

  const handleView = async (quotation) => {
    await fetchQuotationItems(quotation.id);
    // Fetch costing sheet data if available
    try {
      const { data: costingSheets } = await supabase
        .from('marketing_costing_sheets')
        .select('*')
        .eq('quotation_id', quotation.id)
        .order('created_at', { ascending: false })
        .limit(1);
      
      if (costingSheets && costingSheets.length > 0) {
        quotation.costingSheet = costingSheets[0];
      }
    } catch (error) {
      console.error('Error fetching costing sheet:', error);
    }
    setViewingQuotation(quotation);
    setShowViewModal(true);
    setMenuOpen(null);
  };

  const handleEdit = (quotation) => {
    setEditingQuotation(quotation);
    setFormData({
      enquiry_id: quotation.enquiry_id || '',
      client_id: quotation.client_id || '',
      quotation_date: quotation.quotation_date || new Date().toISOString().split('T')[0],
      valid_until: quotation.valid_until || '',
      revision_number: quotation.revision_number || 1,
      gst_type: quotation.gst_type || 'IGST',
      gst_percentage: quotation.gst_percentage || 18,
      payment_terms: quotation.payment_terms || '',
      terms_and_conditions: quotation.terms_and_conditions || '',
      status: quotation.status || 'Draft',
      assigned_to: quotation.assigned_to || '',
    });
    setSelectedQuotation(quotation);
    setActiveTab('list');
    setShowForm(true);
    setMenuOpen(null);
  };

  const handleDelete = async (id) => {
    if (!(await confirmDialog({ title: "Delete quotation", message: 'Are you sure you want to delete this quotation?', confirmLabel: "Delete", tone: "danger" }))) return;

    try {
      // First, get the quotation to find its enquiry_id
      const { data: quotation } = await supabase
        .from('marketing_quotations')
        .select('enquiry_id')
        .eq('id', id)
        .single();

      // Delete the quotation
      const { error } = await supabase
        .from('marketing_quotations')
        .delete()
        .eq('id', id);

      if (error) throw error;

      // Check if there are any other quotations for this enquiry
      if (quotation?.enquiry_id) {
        const { data: otherQuotations } = await supabase
          .from('marketing_quotations')
          .select('id')
          .eq('enquiry_id', quotation.enquiry_id)
          .limit(1);

        // If no other quotations exist for this enquiry, update the enquiry flag
        if (!otherQuotations || otherQuotations.length === 0) {
          await supabase
            .from('marketing_enquiries')
            .update({ 
              is_converted_to_quotation: false,
              converted_quotation_id: null,
              status: 'New'
            })
            .eq('id', quotation.enquiry_id);
        }
      }

      fetchQuotations();
      setMenuOpen(null);
    } catch (error) {
      console.error('Error deleting quotation:', error);
      toast.error('Error deleting quotation: ' + error.message);
    }
  };


  const generatePDF = async (quotation) => {
    try {
      const logoBase64 = await getBase64Image(INDUS_LOGO_SRC);
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

      // Logo
      doc.addImage(logoBase64, 'PNG', 155, 5, 35, 35);
      let yPos = 50;

      // Header
      doc.setFontSize(20);
      doc.text('QUOTATION', 105, yPos, { align: 'center' });
      yPos += 10;

      // Quotation details
      doc.setFontSize(10);
      doc.text(`Quotation No: ${quotation.quotation_number}`, 20, yPos);
      doc.text(`Date: ${formatDateDdMmYyyy(quotation.quotation_date)}`, 20, yPos + 5);
      if (quotation.valid_until) {
        doc.text(`Valid Until: ${formatDateDdMmYyyy(quotation.valid_until)}`, 20, yPos + 10);
      }
      yPos += 20;

      // Client details
      if (quotation.marketing_clients) {
        doc.setFontSize(12);
        doc.text('To:', 20, yPos);
        doc.setFontSize(10);
        doc.text(quotation.marketing_clients.client_name, 20, yPos + 5);
        yPos += 15;
      }

      // Items table
      const items = quotationItems.length > 0 ? quotationItems : [
        { item_description: 'Total from Costing Sheet', quantity: 1, unit_price: quotation.total_amount, total_amount: quotation.total_amount }
      ];

      const tableData = items.map(item => [
        item.item_description || '',
        parseFloat(item.quantity || 1).toFixed(2),
        `₹${parseFloat(item.unit_price || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
        `₹${parseFloat(item.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
      ]);

      doc.autoTable({
        startY: yPos,
        head: [['Description', 'Qty', 'Unit Price', 'Total']],
        body: tableData,
        theme: 'striped',
        headStyles: { fillColor: [128, 0, 128] },
      });

      yPos = doc.lastAutoTable.finalY + 10;

      // Totals
      const subtotal = quotation.total_amount || 0;
      const gstAmount = quotation.gst_amount || 0;
      const finalAmount = quotation.final_amount || 0;

      doc.setFontSize(10);
      doc.text(`Subtotal: ₹${subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 150, yPos, { align: 'right' });
      yPos += 5;
      doc.text(`GST (${quotation.gst_type} ${quotation.gst_percentage}%): ₹${gstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 150, yPos, { align: 'right' });
      yPos += 5;
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text(`Total: ₹${finalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 150, yPos, { align: 'right' });
      yPos += 10;

      // Terms and conditions
      if (quotation.terms_and_conditions) {
        doc.setFontSize(10);
        doc.setFont('helvetica', 'normal');
        doc.text('Terms & Conditions:', 20, yPos);
        yPos += 5;
        const terms = quotation.terms_and_conditions.split('\n');
        terms.forEach(term => {
          doc.text(`• ${term}`, 25, yPos);
          yPos += 5;
        });
      }

      // Save PDF
      const pdfBlob = doc.output('blob');
      const fileName = `${quotation.quotation_number}.pdf`;
      
      // Upload to storage
      const { data: { user } } = await supabase.auth.getUser();
      const filePath = `quotations/${quotation.id}/${fileName}`;
      
      const { error: uploadError } = await supabase.storage
        .from('marketing-documents')
        .upload(filePath, pdfBlob, { contentType: 'application/pdf', upsert: true });

      if (!uploadError) {
        const { data: { publicUrl } } = supabase.storage
          .from('marketing-documents')
          .getPublicUrl(filePath);

        await supabase
          .from('marketing_quotations')
          .update({ pdf_path: filePath })
          .eq('id', quotation.id);

        // Download PDF
        const url = window.URL.createObjectURL(pdfBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
        window.URL.revokeObjectURL(url);
      }
    } catch (error) {
      console.error('Error generating PDF:', error);
      toast.error('Error generating PDF: ' + error.message);
    }
  };

  const getBase64Image = (url) => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'Anonymous';
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = reject;
      img.src = url;
    });
  };

  const handleExport = () => {
    if (activeTab === 'internal') {
      const exportData = quotationsWithCosting.map((quotation) => ({
        'Quotation Number': quotation.quotation_number,
        'Client': quotation.marketing_clients?.client_name || '-',
        'Subject': quotation.subject_title || '-',
        'Line Description': quotation.subject || '-',
        'Final Amount (Rs.)': quotation.finalAmount > 0 ? quotation.finalAmount : 0,
        'Internal Quotation Date': quotation.internalQuotationCreatedDate
          ? formatDateDdMmYyyy(quotation.internalQuotationCreatedDate)
          : (quotation.created_at ? formatDateDdMmYyyy(quotation.created_at) : '-'),
        'Status': quotation.subject_title || quotation.subject ? 'Saved' : (quotation.status || 'Sent'),
      }));
      exportToExcel(exportData, 'Internal_Quotations_Export', 'Internal Quotations');
      return;
    }

    const rows = activeTab === 'followup'
      ? quotations.filter((quotation) => {
          const converted = Boolean(quotation.convertedToPurchaseOrder);
          if (followUpList === 'converted' ? !converted : converted) return false;
          const sheetType = quotation.marketing_enquiries?.cost_sheet_type || '';
          if (followUpSheetFilter && sheetType !== followUpSheetFilter) return false;
          return quotationMatchesSearch(quotation, followUpSearchQuery);
        })
      : quotations;
    const exportData = rows.map(quotation => ({
      'Quotation Number': quotation.quotation_number,
      'Date': quotation.quotation_date,
      'Client': quotation.marketing_clients?.client_name || '-',
      'Enquiry Number': quotation.marketing_enquiries?.enquiry_number || '-',
      'Total Amount (₹)': quotation.total_amount || 0,
      'GST Amount (₹)': quotation.gst_amount || 0,
      'Final Amount (₹)': quotation.final_amount || 0,
      'Status': quotation.status,
      'Quotation Converted to Purchase Order': quotation.convertedToPurchaseOrder ? 'Converted' : 'Pending',
      'Purchase Order': quotation.purchaseOrder?.po_number || quotation.purchaseOrder?.contract_number || '-',
      'Follow-up Date': quotation.follow_up_date ? formatDateDdMmYyyy(quotation.follow_up_date) : '-',
    }));
    exportToExcel(
      exportData,
      activeTab === 'followup' ? 'Follow_Up_Plan_Export' : 'Quotations_Export',
      activeTab === 'followup' ? 'Follow-up Plan' : 'Quotations'
    );
  };

  const openPurchaseOrderForQuotation = (quotation) => {
    if (!quotation?.id) return;
    if (quotation.convertedToPurchaseOrder && quotation.purchaseOrder?.id) {
      navigate(`/app/marketing/purchase-orders?contract_id=${quotation.purchaseOrder.id}`);
      return;
    }
    navigate(`/app/marketing/purchase-orders?quotation_id=${quotation.id}`);
  };

  const saveFollowUpDate = async (quotation, nextDate) => {
    const value = nextDate || null;
    const apply = (row) => (row.id === quotation.id ? { ...row, follow_up_date: value } : row);
    setQuotations((prev) => prev.map(apply));
    setQuotationsWithRevisionCount((prev) => prev.map(apply));
    setSavingFollowUpId(quotation.id);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from('marketing_quotations')
      .update({
        follow_up_date: value,
        updated_at: new Date().toISOString(),
        ...(user?.id ? { updated_by: user.id } : {}),
      })
      .eq('id', quotation.id);
    setSavingFollowUpId('');
    if (error) {
      console.error('Error saving follow-up date:', error);
      toast.warning('Could not save the follow-up date', 'The quotation is still available for follow-up.');
      fetchQuotations();
    }
  };

  const handleCreateCosting = async (quotationId) => {
    if (!quotationId) {
      toast.warning('Please select a quotation first');
      return;
    }

    try {
      setSelectedQuotationIdForEditor(quotationId);
      setIsCostingSheetViewMode(false);
      setShowCostingSheetEditor(true);
    } catch (error) {
      console.error('Error creating/finding quotation:', error);
      toast.error('Error: ' + error.message);
    }
  };

  const handleEditCostingSheet = (costingSheet) => {
    setSelectedQuotationIdForEditor(costingSheet.quotation_id);
    setIsCostingSheetViewMode(false);
    setShowCostingSheetEditor(true);
  };

  const handleViewCostingSheet = (costingSheet) => {
    setSelectedQuotationIdForEditor(costingSheet.quotation_id);
    setIsCostingSheetViewMode(true);
    setShowCostingSheetEditor(true);
  };

  const handleDeleteCostingSheet = async (costingSheet) => {
    if (!(await confirmDialog({ title: "Delete costing sheet", message: 'Are you sure you want to delete this costing sheet?', confirmLabel: "Delete", tone: "danger" }))) {
      return;
    }

    try {
      const { error } = await supabase
        .from('marketing_costing_sheets')
        .delete()
        .eq('id', costingSheet.id);

      if (error) throw error;

      toast.success('Costing sheet deleted successfully!');
      fetchCostingSheets();
    } catch (error) {
      console.error('Error deleting costing sheet:', error);
      toast.error('Error deleting costing sheet: ' + error.message);
    }
  };

  const handleCostingSheetSaveSuccess = () => {
    fetchCostingSheets();
    fetchQuotations();
    fetchQuotationsWithCosting();
    setShowCostingSheetEditor(false);
    setSelectedQuotationIdForEditor(null);
    setIsCostingSheetViewMode(false);
  };

  const handleCreateInternalQuotation = (quotationId) => {
    setSelectedQuotationId(quotationId);
    setShowInternalForm(true);
  };

  const handleViewInternalQuotation = (quotationId) => {
    setSelectedQuotationId(quotationId);
    setShowInternalForm(true);
  };

  const handleEditInternalQuotation = (quotationId) => {
    setSelectedQuotationId(quotationId);
    setShowInternalForm(true);
  };

  const handleDeleteInternalQuotation = async (quotationId) => {
    if (!(await confirmDialog({ title: "Delete internal quotation data", message: 'Are you sure you want to delete this internal quotation data? This will clear the subject and terms data.', confirmLabel: "Delete", tone: "danger" }))) {
      return;
    }

    try {
      const { data: { user } } = await supabase.auth.getUser();
      
      const { error } = await supabase
        .from('marketing_quotations')
        .update({
          subject_title: null,
          subject: null,
          signed_by: null,
          signature_path: null,
          updated_by: user.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', quotationId);

      if (error) throw error;

      toast.success('Internal quotation data deleted successfully!');
      fetchQuotationsWithCosting();
    } catch (error) {
      console.error('Error deleting internal quotation:', error);
      toast.error('Error deleting internal quotation: ' + error.message);
    }
  };

  const handleRevision = async (quotation) => {
    // Get the latest revision number to show in modal
    const { data: latestRevision } = await supabase
      .from('marketing_quotation_revisions')
      .select('revision_number')
      .eq('quotation_id', quotation.id)
      .order('revision_number', { ascending: false })
      .limit(1)
      .single();

    const nextRevisionNumber = latestRevision ? latestRevision.revision_number + 1 : 1;
    
    setSelectedQuotationForRevision({
      ...quotation,
      nextRevisionNumber
    });
    setRevisionFormData({
      upcoming_date: new Date().toISOString().split('T')[0],
      remarks: '',
      status: 'Pending',
    });
    
    // Load costing sheet ID if it exists
    if (quotation.id) {
      const { data } = await supabase
        .from('marketing_costing_sheets')
        .select('id')
        .eq('quotation_id', quotation.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      
      if (data) {
        setRevisionCostingSheetId(data.id);
      } else {
        setRevisionCostingSheetId(null);
      }
    }
    
    setShowRevisionModal(true);
    setMenuOpen(null);
  };

  const handleRevisionSubmit = async (e) => {
    e.preventDefault();
    try {
      const { data: { user } } = await supabase.auth.getUser();
      
      // Use the pre-calculated revision number
      const nextRevisionNumber = selectedQuotationForRevision.nextRevisionNumber || 1;

      // Generate revision quotation number (QT/2025/0015/R1)
      const baseQuotationNumber = selectedQuotationForRevision.quotation_number;
      // Remove any existing revision suffix to get base number
      const baseNumber = baseQuotationNumber.split('/R')[0];
      const revisionQuotationNumber = `${baseNumber}/R${nextRevisionNumber}`;

      // Get original quotation data
      const originalQuotation = selectedQuotationForRevision;

      // Update existing quotation with revision number instead of creating new one
      const { data: updatedQuotation, error: quotationError } = await supabase
        .from('marketing_quotations')
        .update({
          quotation_number: revisionQuotationNumber,
          revision_number: nextRevisionNumber,
          updated_by: user.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', originalQuotation.id)
        .select()
        .single();

      if (quotationError) {
        // If duplicate key error, it means revision quotation already exists
        if (quotationError.message.includes('duplicate key') || quotationError.message.includes('unique constraint')) {
          // Just update the revision_number and other fields without changing quotation_number
          const { data: retryUpdate, error: retryError } = await supabase
            .from('marketing_quotations')
            .update({
              revision_number: nextRevisionNumber,
              updated_by: user.id,
              updated_at: new Date().toISOString(),
            })
            .eq('id', originalQuotation.id)
            .select()
            .single();
          
          if (retryError) throw retryError;
        } else {
          throw quotationError;
        }
      }

      // Create revision record (without revision_quotation_id if column doesn't exist)
      const revisionInsertData = {
        quotation_id: selectedQuotationForRevision.id,
        revision_number: nextRevisionNumber,
        revision_date: revisionFormData.upcoming_date,
        remarks: revisionFormData.remarks,
        created_by: user.id,
      };

      const { data: revisionData, error: revisionError } = await supabase
        .from('marketing_quotation_revisions')
        .insert([revisionInsertData])
        .select()
        .single();

      if (revisionError) {
        // If error is about missing column, try without it
        if (revisionError.message.includes('revision_quotation_id')) {
          const { data: retryData, error: retryError } = await supabase
            .from('marketing_quotation_revisions')
            .insert([{
              quotation_id: selectedQuotationForRevision.id,
              revision_number: nextRevisionNumber,
              revision_date: revisionFormData.upcoming_date,
              remarks: revisionFormData.remarks,
              created_by: user.id,
            }])
            .select()
            .single();
          
          if (retryError) throw retryError;
        } else {
          throw revisionError;
        }
      }

      // Auto-sync with follow-up planner
      const { error: followUpError } = await supabase
        .from('marketing_follow_ups')
        .insert([{
          quotation_id: selectedQuotationForRevision.id,
          follow_up_date: revisionFormData.upcoming_date,
          remarks: `Revision ${nextRevisionNumber}: ${revisionFormData.remarks}`,
          status: revisionFormData.status,
          created_by: user.id,
          updated_by: user.id,
        }]);

      if (followUpError) {
        console.error('Error creating follow-up:', followUpError);
        // Continue even if follow-up creation fails
      }

      // Update quotation follow-up date if it exists
      await supabase
        .from('marketing_quotations')
        .update({ 
          follow_up_date: revisionFormData.upcoming_date,
          updated_by: user.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', selectedQuotationForRevision.id);

      // Email and notification sending removed as per user request

      setShowRevisionModal(false);
      setSelectedQuotationForRevision(null);
      setRevisionFormData({
        upcoming_date: new Date().toISOString().split('T')[0],
        remarks: '',
        status: 'Pending',
      });
      await fetchQuotations();
      await fetchCostingSheets();
      await fetchQuotationsWithCosting();
      // Show alert only once
      const alertShown = sessionStorage.getItem(`revision_alert_${selectedQuotationForRevision.id}_${nextRevisionNumber}`);
      if (!alertShown) {
        toast.success(`Revision ${nextRevisionNumber} created successfully and synced with follow-up planner!`);
        sessionStorage.setItem(`revision_alert_${selectedQuotationForRevision.id}_${nextRevisionNumber}`, 'true');
      }
    } catch (error) {
      console.error('Error saving revision:', error);
      toast.error('Error saving revision: ' + error.message);
    }
  };

  const sendRevisionNotification = async (quotation, remarks) => {
    try {
      // Create notification record (you may need to create a notifications table)
      const { data: { user } } = await supabase.auth.getUser();
      await supabase
        .from('marketing_notifications')
        .insert([{
          type: 'quotation_revision',
          title: `Quotation Revision Due: ${quotation.quotation_number}`,
          message: `Revision reminder for ${quotation.quotation_number}: ${remarks}`,
          quotation_id: quotation.id,
          created_by: user.id,
        }])
        .catch(err => {
          // If notifications table doesn't exist, just log the error
          console.log('Notifications table not found, skipping notification save');
        });
    } catch (error) {
      console.error('Error sending notification:', error);
    }
  };

  const sendRevisionEmail = async (quotation, remarks) => {
    try {
      // Fetch client email if not already loaded
      let clientEmail = quotation.marketing_clients?.contact_email;
      let clientName = quotation.marketing_clients?.client_name;
      
      if (!clientEmail && quotation.client_id) {
        const { data: client } = await supabase
          .from('marketing_clients')
          .select('client_name, contact_email')
          .eq('id', quotation.client_id)
          .single();
        
        if (client) {
          clientEmail = client.contact_email;
          clientName = client.client_name;
        }
      }
      
      if (!clientEmail) {
        console.log('No client email found for quotation:', quotation.quotation_number);
        return;
      }

      const subject = `Quotation Revision Reminder - ${quotation.quotation_number}`;
      const body = `Dear ${clientName || 'Valued Client'},

This is a reminder regarding the revision of quotation ${quotation.quotation_number}.

Remarks: ${remarks}

Please review and provide your feedback at your earliest convenience.

Best regards,
Marketing Team`;

      // Use mailto link as a fallback (you can integrate with your email service)
      const mailtoLink = `mailto:${clientEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      window.open(mailtoLink);
      
      // If you have an email service configured, you can call it here
      // await supabase.functions.invoke('send-email', { body: { to: clientEmail, subject, body } });
    } catch (error) {
      console.error('Error sending email:', error);
    }
  };

  const fetchRevisionHistory = async (quotationId) => {
    try {
      const { data, error } = await supabase
        .from('marketing_quotation_revisions')
        .select('*')
        .eq('quotation_id', quotationId)
        .order('revision_number', { ascending: true }); // Order: 1, 2, 3...

      if (error) throw error;
      
      // Fetch base quotation to get quotation number
      const { data: baseQuotation } = await supabase
        .from('marketing_quotations')
        .select('quotation_number')
        .eq('id', quotationId)
        .single();

      // Fetch quotation data to get final_amount for each revision
      // Since we can't use revision_quotation_id, we'll search for quotations with revision numbers
      let allQuotations = [];
      if (baseQuotation?.quotation_number) {
        const baseNumber = baseQuotation.quotation_number;
        const { data: revisionQuotations } = await supabase
          .from('marketing_quotations')
          .select('id, quotation_number, final_amount, created_at, revision_number')
          .ilike('quotation_number', `${baseNumber}/R%`)
          .order('created_at', { ascending: false });
        
        allQuotations = revisionQuotations || [];
      }

      // Determine which revision is active (not completed)
      const revisions = (data || []).map(rev => {
        // Try to find matching revision quotation by checking quotation numbers with /R pattern
        const baseQuotation = allQuotations?.find(q => q.id === quotationId);
        const baseNumber = baseQuotation?.quotation_number || '';
        const revisionQuotation = allQuotations?.find(q => 
          q.quotation_number === `${baseNumber}/R${rev.revision_number}` ||
          q.quotation_number?.includes(`/R${rev.revision_number}`)
        );

        return {
          ...rev,
          isActive: rev.status !== 'Completed',
          created_by_user: { email: 'User' },
          revision_quotation: revisionQuotation || null
        };
      });
      
      setRevisionHistory(revisions);
      setShowRevisionHistory(true);
    } catch (error) {
      console.error('Error fetching revision history:', error);
      toast.error('Error fetching revision history: ' + error.message);
    }
  };

  const pendingQuotations = quotations.filter((quotation) => !quotation.convertedToPurchaseOrder);
  const pendingCount = pendingQuotations.length;
  const todayIso = new Date().toISOString().split('T')[0];
  const followUpMatches = (quotation) => {
    const sheetType = quotation.marketing_enquiries?.cost_sheet_type || '';
    if (followUpSheetFilter && sheetType !== followUpSheetFilter) return false;
    return quotationMatchesSearch(quotation, followUpSearchQuery);
  };
  const visiblePendingQuotations = pendingQuotations.filter(followUpMatches).slice().sort((a, b) => {
    const aDate = a.follow_up_date || '9999-12-31';
    const bDate = b.follow_up_date || '9999-12-31';
    if (aDate !== bDate) return aDate < bDate ? -1 : 1;
    return String(b.quotation_date || '').localeCompare(String(a.quotation_date || ''));
  });
  const convertedQuotations = quotations.filter((quotation) => quotation.convertedToPurchaseOrder);
  const visibleConvertedQuotations = convertedQuotations.filter(followUpMatches).slice().sort((a, b) => (
    String(b.quotation_date || '').localeCompare(String(a.quotation_date || ''))
  ));

  const trackerTitle =
    activeTab === 'followup' ? 'Follow-up Plan' :
    activeTab === 'list' ? 'Quotation Tracker' :
    activeTab === 'costing' ? 'Costing Sheet' :
    'Internal Quotation';
  const trackerSubtitle =
    activeTab === 'followup' ? 'Track quotations still waiting for a purchase order, and the ones already converted' :
    activeTab === 'list' ? 'Manage all quotations and costing sheets' :
    activeTab === 'costing' ? 'Create and manage costing sheets for approved quotations' :
    'Create and manage internal quotations from costing sheets';

  return (
    <PageShell className="w-full h-screen overflow-y-auto p-2 sm:p-3 md:p-4 lg:p-6">
      <div className="bg-surface shadow-card border border-border p-3 sm:p-4 md:p-6 rounded-card mb-4 md:mb-6">
        <PageTaskHeader title={trackerTitle} subtitle={trackerSubtitle} className="mb-4 md:mb-6">
          <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 w-full sm:w-auto">
            <SecondaryButton onClick={handleExport} className="!bg-ink-secondary !text-white hover:!bg-ink border-0">
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Export Excel</span>
              <span className="sm:hidden">Export</span>
            </SecondaryButton>
            {activeTab !== 'followup' && (
            <PrimaryButton
              icon={Plus}
              onClick={() => {
                if (activeTab === 'list') {
                  setEditingQuotation(null);
                  setFormData({
                    enquiry_id: enquiryId || '',
                    client_id: '',
                    quotation_date: new Date().toISOString().split('T')[0],
                    valid_until: '',
                    revision_number: 1,
                    gst_type: 'IGST',
                    gst_percentage: 18,
                    payment_terms: '',
                    terms_and_conditions: '',
                    status: 'Draft',
                    assigned_to: '',
                  });
                  setShowForm(true);
                } else if (activeTab === 'costing') {
                  setShowNewCostingSheetForm(true);
                } else if (activeTab === 'internal') {
                  setShowInternalForm(true);
                }
              }}
            >
              {activeTab === 'list' ? 'New Quotation' :
               activeTab === 'costing' ? 'New Costing Sheet' :
               'New Internal Quotation'}
            </PrimaryButton>
            )}
          </div>
        </PageTaskHeader>

        {/* Tabs */}
        <div className="mb-4 md:mb-6 border-b">
          <div className="flex space-x-1 overflow-x-auto">
            <button
              onClick={() => setActiveTab('list')}
              className={`px-4 py-2 font-medium text-sm sm:text-base whitespace-nowrap ${
                activeTab === 'list'
                  ? 'border-b-2 border-purple-600 text-purple-600'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Quotation List
            </button>
              <button
                onClick={() => setActiveTab('costing')}
              className={`px-4 py-2 font-medium text-sm sm:text-base whitespace-nowrap ${
                  activeTab === 'costing'
                  ? 'border-b-2 border-green-600 text-green-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Costing Sheet
              </button>
            <button
              onClick={() => setActiveTab('internal')}
              className={`px-4 py-2 font-medium text-sm sm:text-base whitespace-nowrap ${
                activeTab === 'internal'
                  ? 'border-b-2 border-red-600 text-red-700'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Internal Quotation
            </button>
            <button
              onClick={() => setActiveTab('followup')}
              className={`px-4 py-2 font-medium text-sm sm:text-base whitespace-nowrap ${
                activeTab === 'followup'
                  ? 'border-b-2 border-amber-600 text-amber-700'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Follow-up Plan
              <span className={`ml-2 inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold ${
                activeTab === 'followup' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600'
              }`}>
                {pendingCount}
              </span>
            </button>
          </div>
        </div>

        {/* Content */}
        {activeTab === 'followup' && (
          <div className="space-y-4">
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="px-3 pt-3">
                <WorkingCostSheetFilter
                  value={followUpSheetFilter}
                  onChange={setFollowUpSheetFilter}
                  domesticCount={quotations.filter((quotation) => quotation.marketing_enquiries?.cost_sheet_type === 'domestic').length}
                  internationalCount={quotations.filter((quotation) => quotation.marketing_enquiries?.cost_sheet_type === 'international').length}
                />
              </div>
              <div className="border-b border-gray-200 p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="relative min-w-0 flex-1">
                    <Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" />
                    <input
                      type="text"
                      placeholder={followUpList === 'converted'
                        ? 'Search converted quotations...'
                        : 'Search pending quotations...'}
                      value={followUpSearchQuery}
                      onChange={(e) => setFollowUpSearchQuery(e.target.value)}
                      className="w-full rounded-md border border-gray-300 py-1.5 pl-10 pr-4 text-sm focus:border-transparent focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-gray-50 p-1">
                    <button
                      type="button"
                      onClick={() => setFollowUpList('pending')}
                      className={`rounded-md px-3 py-1.5 text-sm font-semibold ${
                        followUpList === 'pending'
                          ? 'bg-amber-600 text-white shadow-sm'
                          : 'text-gray-600 hover:bg-white'
                      }`}
                    >
                      Pending
                      <span className={`ml-1.5 rounded-full px-1.5 text-[11px] ${
                        followUpList === 'pending' ? 'bg-amber-500 text-white' : 'bg-gray-200 text-gray-700'
                      }`}>{pendingCount}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFollowUpList('converted')}
                      className={`rounded-md px-3 py-1.5 text-sm font-semibold ${
                        followUpList === 'converted'
                          ? 'bg-gray-700 text-white shadow-sm'
                          : 'text-gray-600 hover:bg-white'
                      }`}
                    >
                      Converted
                      <span className={`ml-1.5 rounded-full px-1.5 text-[11px] ${
                        followUpList === 'converted' ? 'bg-gray-600 text-white' : 'bg-gray-200 text-gray-700'
                      }`}>{convertedQuotations.length}</span>
                    </button>
                  </div>
                </div>
              </div>

            {loading ? (
              <div className="p-4 text-center text-gray-500">
                <div className="inline-block h-6 w-6 animate-spin rounded-full border-b-2 border-amber-600"></div>
                <p className="mt-2 text-sm">Loading...</p>
              </div>
            ) : followUpList === 'pending' ? (
                  visiblePendingQuotations.length === 0 ? (
                    <div className="p-6 text-center text-sm text-gray-500">
                      {pendingQuotations.length === 0
                        ? 'No quotations are waiting for follow-up.'
                        : 'No pending quotations match this search.'}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[1100px] text-xs">
                        <thead className="border-b border-gray-200 bg-gray-100">
                          <tr>
                            <th className="w-11 px-3 py-2 text-center text-[11px] font-bold uppercase tracking-wider text-gray-700">S.No</th>
                            <SortableTh label="Quotation ID" column="number" sort={pendingSort} onSort={setPendingSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <SortableTh label="Client Name" column="client" sort={pendingSort} onSort={setPendingSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <SortableTh label="Item Name" column="item" sort={pendingSort} onSort={setPendingSort} className="min-w-[200px] px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <SortableTh label="Enquiry ID" column="enquiry" sort={pendingSort} onSort={setPendingSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <SortableTh label="Total Amount" column="amount" sort={pendingSort} onSort={setPendingSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <SortableTh label="Quotation Date" column="date" sort={pendingSort} onSort={setPendingSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <SortableTh label="Follow-up Date" column="follow" sort={pendingSort} onSort={setPendingSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                            <th className="px-3 py-2 text-center text-[11px] font-bold uppercase tracking-wider text-gray-700">Quotation Converted to Purchase Order</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 bg-white">
                          {sortRows(visiblePendingQuotations, pendingSort, (row, key) => {
                            if (key === "number") return row.quotation_number || "";
                            if (key === "client") return row.marketing_clients?.client_name || "";
                            if (key === "item") return (row.itemNames || []).join(", ");
                            if (key === "enquiry") return row.marketing_enquiries?.enquiry_number || "";
                            if (key === "amount") return Number(row.final_amount) || 0;
                            if (key === "date") return row.quotation_date || "";
                            if (key === "follow") return row.follow_up_date || "";
                            return "";
                          }).map((quotation, index) => {
                            const overdue = quotation.follow_up_date && quotation.follow_up_date < todayIso;
                            return (
                              <tr key={quotation.id} className="transition-colors hover:bg-amber-50/40">
                                <td className="px-3 py-2 text-center tabular-nums text-gray-600">{index + 1}</td>
                                <td className="px-3 py-2 text-xs font-semibold text-gray-900">{quotation.quotation_number}</td>
                                <td className="px-3 py-2 text-xs font-medium text-gray-700">{quotation.marketing_clients?.client_name || '-'}</td>
                                <td className="px-3 py-2 align-top"><ItemNameMenu names={quotation.itemNames || []} /></td>
                                <td className="px-3 py-2 text-xs text-gray-600">{quotation.marketing_enquiries?.enquiry_number || '-'}</td>
                                <td className="px-3 py-2 text-xs font-semibold text-gray-900">
                                  ₹{parseFloat(quotation.final_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                </td>
                                <td className="px-3 py-2 text-xs text-gray-600">{formatDateDdMmYyyy(quotation.quotation_date)}</td>
                                <td className="px-3 py-2">
                                  <FormDateInput
                                    compact
                                    aria-label={`Follow-up date for ${quotation.quotation_number}`}
                                    value={quotation.follow_up_date || ''}
                                    onChange={(e) => saveFollowUpDate(quotation, e.target.value)}
                                    disabled={savingFollowUpId === quotation.id}
                                    className={`w-[9.5rem] text-xs ${overdue ? 'text-red-700' : ''}`}
                                  />
                                  {overdue && <p className="mt-1 text-[10px] font-semibold text-red-700">Overdue</p>}
                                </td>
                                <td className="px-3 py-2 text-center">
                                  <QuotationConvertButton
                                    converted={false}
                                    onClick={() => openPurchaseOrderForQuotation(quotation)}
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )
            ) : (
              visibleConvertedQuotations.length === 0 ? (
                <div className="p-6 text-center text-sm text-gray-500">
                  {convertedQuotations.length === 0
                    ? 'No quotation has been converted to a purchase order yet.'
                    : 'No converted quotations match this search.'}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1100px] text-xs">
                    <thead className="border-b border-gray-200 bg-gray-100">
                      <tr>
                        <th className="w-11 px-3 py-2 text-center text-[11px] font-bold uppercase tracking-wider text-gray-700">S.No</th>
                        <SortableTh label="Quotation ID" column="number" sort={convertedSort} onSort={setConvertedSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                        <SortableTh label="Client Name" column="client" sort={convertedSort} onSort={setConvertedSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                        <SortableTh label="Item Name" column="item" sort={convertedSort} onSort={setConvertedSort} className="min-w-[200px] px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                        <SortableTh label="Enquiry ID" column="enquiry" sort={convertedSort} onSort={setConvertedSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                        <SortableTh label="Total Amount" column="amount" sort={convertedSort} onSort={setConvertedSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                        <SortableTh label="Purchase Order" column="po" sort={convertedSort} onSort={setConvertedSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                        <th className="px-3 py-2 text-center text-[11px] font-bold uppercase tracking-wider text-gray-700">Quotation Converted to Purchase Order</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 bg-white">
                      {sortRows(visibleConvertedQuotations, convertedSort, (row, key) => {
                        if (key === "number") return row.quotation_number || "";
                        if (key === "client") return row.marketing_clients?.client_name || "";
                        if (key === "item") return (row.itemNames || []).join(", ");
                        if (key === "enquiry") return row.marketing_enquiries?.enquiry_number || "";
                        if (key === "amount") return Number(row.final_amount) || 0;
                        if (key === "po") return row.purchaseOrder?.po_number || row.purchaseOrder?.contract_number || "";
                        return "";
                      }).map((quotation, index) => (
                        <tr key={quotation.id} className="transition-colors hover:bg-gray-50">
                          <td className="px-3 py-2 text-center tabular-nums text-gray-600">{index + 1}</td>
                          <td className="px-3 py-2 text-xs font-semibold text-gray-900">{quotation.quotation_number}</td>
                          <td className="px-3 py-2 text-xs font-medium text-gray-700">{quotation.marketing_clients?.client_name || '-'}</td>
                          <td className="px-3 py-2 align-top"><ItemNameMenu names={quotation.itemNames || []} /></td>
                          <td className="px-3 py-2 text-xs text-gray-600">{quotation.marketing_enquiries?.enquiry_number || '-'}</td>
                          <td className="px-3 py-2 text-xs font-semibold text-gray-900">
                            ₹{parseFloat(quotation.final_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-2 text-xs text-gray-700">
                            {quotation.purchaseOrder?.po_number || quotation.purchaseOrder?.contract_number || '-'}
                          </td>
                          <td className="px-3 py-2 text-center">
                            <QuotationConvertButton
                              converted
                              onClick={() => openPurchaseOrderForQuotation(quotation)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
            </div>
          </div>
        )}

        {activeTab === 'list' && (
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden" style={{ overflow: 'visible' }}>
            <div className="px-3 pt-3">
              <WorkingCostSheetFilter
                value={quotationSheetFilter}
                onChange={setQuotationSheetFilter}
                domesticCount={quotations.filter((quotation) => quotation.marketing_enquiries?.cost_sheet_type === 'domestic').length}
                internationalCount={quotations.filter((quotation) => quotation.marketing_enquiries?.cost_sheet_type === 'international').length}
              />
            </div>
            {/* Search Bar */}
            <div className="p-3 border-b border-gray-200">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                <input
                  type="text"
                  placeholder="Search by quotation number, client, enquiry, or item name..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-10 pr-4 py-1.5 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                />
              </div>
            </div>
            {loading ? (
              <div className="p-4 text-center text-gray-500">
                <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-purple-600"></div>
                <p className="mt-2 text-sm">Loading...</p>
              </div>
            ) : quotations.length === 0 ? (
              <div className="p-6 text-center text-gray-500">
                <FileText className="w-10 h-10 mx-auto text-gray-400 mb-2" />
                <p className="text-base font-medium">No quotations found</p>
                <p className="text-xs mt-1">Create your first quotation to get started</p>
              </div>
            ) : (
              <div className="overflow-x-auto" style={{ scrollbarWidth: 'thin', scrollbarColor: 'var(--accent-text) var(--surface-sunken)' }}>
                <style>{`
                  .overflow-x-auto::-webkit-scrollbar {
                    height: 8px;
                  }
                  .overflow-x-auto::-webkit-scrollbar-track {
                    background: var(--surface-sunken);
                    border-radius: 4px;
                  }
                  .overflow-x-auto::-webkit-scrollbar-thumb {
                    background: var(--accent);
                    border-radius: 4px;
                  }
                  .overflow-x-auto::-webkit-scrollbar-thumb:hover {
                    background: var(--accent-deep);
                  }
                `}</style>
                <table className="w-full min-w-[1180px] text-xs">
                  <thead className="bg-gray-100 border-b border-gray-200">
                    <tr>
                      <th className="px-3 py-2 text-center text-[11px] font-bold text-gray-700 uppercase tracking-wider w-11">S.No</th>
                      <SortableTh label="Quotation ID" column="number" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Client Name" column="client" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Item Name" column="item" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700 min-w-[200px]" />
                      <SortableTh label="Enquiry ID" column="enquiry" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Total Amount" column="amount" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Quotation Date" column="date" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Status" column="status" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Quotation Converted to Purchase Order" column="po" sort={tableSort} onSort={setTableSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700 min-w-[11rem]" />
                      <th className="px-3 py-2 text-center text-[11px] font-bold text-gray-700 uppercase tracking-wider">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-100">
                    {sortRows(quotations.filter(quotation => {
                      const sheetType = quotation.marketing_enquiries?.cost_sheet_type || '';
                      if (quotationSheetFilter && sheetType !== quotationSheetFilter) return false;
                      return quotationMatchesSearch(quotation, searchQuery);
                    }), tableSort, (row, key) => {
                      if (key === "number") return row.quotation_number || "";
                      if (key === "client") return row.marketing_clients?.client_name || "";
                      if (key === "item") return (row.itemNames || []).join(", ");
                      if (key === "enquiry") return row.marketing_enquiries?.enquiry_number || "";
                      if (key === "amount") return Number(row.final_amount) || 0;
                      if (key === "date") return row.quotation_date || "";
                      if (key === "status") return row.status || "";
                      if (key === "po") return row.convertedToPurchaseOrder ? (row.purchaseOrder?.po_number || row.purchaseOrder?.contract_number || "Converted") : "Not converted";
                      return "";
                    }).map((quotation, index) => {
                      const isLastRow = index === quotations.length - 1;
                      return (
                        <tr key={quotation.id} className="hover:bg-purple-50/30 transition-colors" data-is-last-row={isLastRow}>
                          <td className="px-3 py-2 text-center tabular-nums text-gray-600">{index + 1}</td>
                          <td className="px-3 py-2">
                            <span className="text-xs font-semibold text-gray-900">{quotation.quotation_number}</span>
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-xs text-gray-700 font-medium">
                              {quotation.marketing_clients?.client_name || '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2 align-top">
                            <ItemNameMenu names={quotation.itemNames || []} />
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-xs text-gray-600">
                              {quotation.marketing_enquiries?.enquiry_number || '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-xs font-semibold text-gray-900">
                              ₹{parseFloat(quotation.final_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-xs text-gray-600">
                              {formatDateDdMmYyyy(quotation.quotation_date)}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className={`inline-flex px-2 py-0.5 text-[10px] font-semibold rounded-full ${
                              quotation.status === 'Sent' 
                                ? 'bg-green-100 text-green-700 border border-green-200' 
                                : quotation.status === 'Accepted' 
                                ? 'bg-red-100 text-red-800 border border-red-200'
                                : quotation.status === 'Draft'
                                ? 'bg-gray-100 text-gray-700 border border-gray-200'
                                : quotation.status === 'Approved'
                                ? 'bg-purple-100 text-purple-700 border border-purple-200'
                                : 'bg-yellow-100 text-yellow-700 border border-yellow-200'
                            }`}>
                              {quotation.status}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-col items-start gap-1">
                              <QuotationConvertButton
                                converted={quotation.convertedToPurchaseOrder}
                                onClick={() => openPurchaseOrderForQuotation(quotation)}
                              />
                              {quotation.convertedToPurchaseOrder && (
                                <span className="max-w-[9rem] text-[10px] font-medium leading-tight text-gray-500">
                                  {quotation.purchaseOrder?.po_number || quotation.purchaseOrder?.contract_number || 'Purchase order'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-center" style={{ position: 'relative', overflow: 'visible' }}>
                            <div className="relative inline-block text-center" style={{ zIndex: menuOpen === quotation.id ? 1000 : 'auto' }}>
                              <button
                                id={`menu-btn-${quotation.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMenuOpen(menuOpen === quotation.id ? null : quotation.id);
                                }}
                                className="p-1.5 hover:bg-purple-100 rounded-md transition-colors text-gray-600 hover:text-purple-700"
                                title="Actions"
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                              {menuOpen === quotation.id && (
                                <>
                                  <div 
                                    className="fixed inset-0 z-40" 
                                    onClick={() => setMenuOpen(null)}
                                    style={{ backgroundColor: 'transparent' }}
                                  ></div>
                                  <DropdownMenu
                                    buttonId={`menu-btn-${quotation.id}`}
                                    quotation={quotation}
                                    onView={() => {
                                      handleView(quotation);
                                      setMenuOpen(null);
                                    }}
                                    onEdit={() => {
                                      handleEdit(quotation);
                                      setMenuOpen(null);
                                    }}
                                    onDownloadPDF={() => {
                                      generatePDF(quotation);
                                      setMenuOpen(null);
                                    }}
                                    onDelete={() => {
                                      handleDelete(quotation.id);
                                      setMenuOpen(null);
                                    }}
                                    onRevision={() => {
                                      handleRevision(quotation);
                                      setMenuOpen(null);
                                    }}
                                    onConvertToPo={() => {
                                      openPurchaseOrderForQuotation(quotation);
                                      setMenuOpen(null);
                                    }}
                                    convertedToPurchaseOrder={quotation.convertedToPurchaseOrder}
                                    hasRevisions={quotationsWithRevisionCount.find(q => q.id === quotation.id)?.hasRevisions || false}
                                  />
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'costing' && (
          <div>
            {/* New Costing Sheet Form Modal */}
            {showNewCostingSheetForm && (
              <div className="mb-6 bg-white p-6 rounded-lg border-2 border-purple-200 shadow-lg">
                <div className="flex justify-between items-center mb-4">
                  <h3 className="text-lg font-semibold text-gray-900">Create New Costing Sheet</h3>
                  <button
                    onClick={() => {
                      setShowNewCostingSheetForm(false);
                      setSelectedQuotationId('');
                    }}
                    className="p-2 hover:bg-gray-100 rounded-lg"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Quotation
                  </label>
                  <div className="flex gap-3">
                    <select
                      value={selectedQuotationId}
                      onChange={(e) => setSelectedQuotationId(e.target.value)}
                      className="flex-1 px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500"
                    >
                      <option value="">Select Quotation</option>
                      {costingQuotations.map((quotation) => (
                        <option key={quotation.id} value={quotation.id}>
                          {quotation.quotation_number}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => {
                        if (!selectedQuotationId) {
                          toast.warning('Please select a quotation first');
                          return;
                        }
                        handleCreateCosting(selectedQuotationId);
                        setShowNewCostingSheetForm(false);
                      }}
                      disabled={!selectedQuotationId}
                      className="flex items-center space-x-2 px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Create Costing Sheet</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Costing Sheet Editor */}
            {showCostingSheetEditor && selectedQuotationIdForEditor && (
              <div className="mb-6 bg-white p-6 rounded-lg border border-gray-200">
                <div className="mb-4 flex justify-between items-center">
                  <h3 className="text-lg font-semibold text-gray-900">
                    {isCostingSheetViewMode ? 'Costing Sheet View' : 'Costing Sheet Editor'}
                  </h3>
                  <button
                    onClick={() => {
                      setShowCostingSheetEditor(false);
                      setSelectedQuotationIdForEditor(null);
                      setIsCostingSheetViewMode(false);
                      fetchCostingSheets();
                    }}
                    className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50"
                  >
                    Close
                  </button>
                </div>
                <ExcelCostingSheet
                  quotationId={selectedQuotationIdForEditor}
                  onCostingChange={() => {}}
                  onSaveSuccess={handleCostingSheetSaveSuccess}
                  isViewMode={isCostingSheetViewMode}
                />
              </div>
            )}

            {/* Costing Sheets Table */}
            <div className="bg-white rounded-lg border border-gray-200 shadow-sm">
              <div className="p-4 border-b border-gray-200">
                <h3 className="text-lg font-semibold text-gray-900 mb-4">Costing Sheets</h3>
                <WorkingCostSheetFilter
                  value={costingSheetFilter}
                  onChange={setCostingSheetFilter}
                  domesticCount={costingSheets.filter((sheet) => sheet.marketing_quotations?.marketing_enquiries?.cost_sheet_type === 'domestic').length}
                  internationalCount={costingSheets.filter((sheet) => sheet.marketing_quotations?.marketing_enquiries?.cost_sheet_type === 'international').length}
                />
                {/* Search Bar */}
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                  <input
                    type="text"
                    placeholder="Search by quotation number, client name, or enquiry number..."
                    value={costingSearchQuery}
                    onChange={(e) => setCostingSearchQuery(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 focus:border-transparent"
                  />
                </div>
              </div>
            {loadingCosting ? (
                <div className="p-8 text-center text-gray-500">Loading costing sheets...</div>
              ) : costingSheets.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                  No costing sheets found. Click "+ New Costing Sheet" to create one.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse min-w-full">
                  <thead>
                      <tr className="bg-gray-100 border-b border-gray-200">
                        <th className="px-2 py-2 text-center text-[11px] font-semibold uppercase tracking-wider w-11">S.No</th>
                        <SortableTh label="Quotation ID" column="number" sort={costingSort} onSort={setCostingSort} className="px-2 py-2 text-left text-[11px] font-semibold" />
                        <SortableTh label="Enquiry ID" column="enquiry" sort={costingSort} onSort={setCostingSort} className="px-2 py-2 text-left text-[11px] font-semibold" />
                        <SortableTh label="Working Cost Sheet" column="sheet" sort={costingSort} onSort={setCostingSort} className="px-2 py-2 text-left text-[11px] font-semibold" />
                        <SortableTh label="Client Name" column="client" sort={costingSort} onSort={setCostingSort} className="px-2 py-2 text-left text-[11px] font-semibold" />
                        <SortableTh label="Create Date" column="created" sort={costingSort} onSort={setCostingSort} className="px-2 py-2 text-left text-[11px] font-semibold" />
                        <SortableTh label="Updated" column="updated" sort={costingSort} onSort={setCostingSort} className="px-2 py-2 text-left text-[11px] font-semibold" />
                        <SortableTh label="Final Amount" column="amount" sort={costingSort} onSort={setCostingSort} align="right" className="px-2 py-2 text-right text-[11px] font-semibold" />
                        <th className="px-2 py-2 text-center text-[11px] font-semibold uppercase tracking-wider">Actions</th>
                    </tr>
                  </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {sortRows(costingSheets.filter((sheet) => {
                        const quotation = sheet.marketing_quotations;
                        const sheetType = quotation?.marketing_enquiries?.cost_sheet_type || '';
                        if (costingSheetFilter && sheetType !== costingSheetFilter) return false;
                        if (!costingSearchQuery) return true;
                        const query = costingSearchQuery.toLowerCase();
                        const quotationNumber = quotation?.quotation_number?.toLowerCase() || '';
                        const clientName = quotation?.marketing_clients?.client_name?.toLowerCase() || '';
                        const enquiryNumber = quotation?.marketing_enquiries?.enquiry_number?.toLowerCase() || '';
                        const sheetLabel = workingCostSheetLabel(sheetType).toLowerCase();
                        return quotationNumber.includes(query) || 
                               clientName.includes(query) || 
                               enquiryNumber.includes(query) ||
                               sheetLabel.includes(query);
                      }), costingSort, (row, key) => {
                        const quotation = row.marketing_quotations;
                        if (key === "number") return quotation?.quotation_number || "";
                        if (key === "enquiry") return quotation?.marketing_enquiries?.enquiry_number || "";
                        if (key === "sheet") return workingCostSheetLabel(quotation?.marketing_enquiries?.cost_sheet_type) || "";
                        if (key === "client") return quotation?.marketing_clients?.client_name || "";
                        if (key === "created") return row.created_at || "";
                        if (key === "updated") return row.updated_at || row.created_at || "";
                        if (key === "amount") return Number(row.total_price) || 0;
                        return "";
                      }).map((sheet, idx) => {
                        const quotation = sheet.marketing_quotations;
                        const finalAmount = parseFloat(sheet.total_price || 0);
                        return (
                          <tr key={sheet.id} className="hover:bg-green-50/30 transition-colors border-b border-gray-200">
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-center tabular-nums text-gray-600">{idx + 1}</td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs font-medium text-gray-900">
                              {quotation?.quotation_number || '-'}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-gray-700">
                              {quotation?.marketing_enquiries?.enquiry_number || '-'}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-gray-800">
                              {workingCostSheetLabel(quotation?.marketing_enquiries?.cost_sheet_type) || '-'}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-gray-700">
                              {quotation?.marketing_clients?.client_name || '-'}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-gray-600">
                              {sheet.created_at ? formatDateDdMmYyyy(sheet.created_at) : '-'}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-gray-600">
                              {sheet.updated_at ? formatDateDdMmYyyy(sheet.updated_at) : (sheet.created_at ? formatDateDdMmYyyy(sheet.created_at) : '-')}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-xs text-right font-semibold text-gray-900">
                              {finalAmount > 0 ? `₹${finalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '-'}
                        </td>
                            <td className="px-2 py-2 whitespace-nowrap text-center">
                              <div className="flex items-center justify-center gap-1">
                          <button
                                  onClick={() => handleViewCostingSheet(sheet)}
                                  className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors"
                                  title="View"
                          >
                                  <Eye className="w-3.5 h-3.5" />
                          </button>
                                <button
                                  onClick={() => handleEditCostingSheet(sheet)}
                                  className="p-1.5 text-green-600 hover:bg-green-50 rounded transition-colors"
                                  title="Edit"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => handleDeleteCostingSheet(sheet)}
                                  className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors"
                                  title="Delete"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                        </td>
                      </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
            </div>
          </div>
        )}

        {activeTab === 'internal' && (
          <div>
            {/* Search Bar */}
            <div className="mb-4 bg-white p-4 rounded-lg border border-gray-200 shadow-sm">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                <input
                  type="text"
                  placeholder="Search by quotation number, client, subject, or line description..."
                  value={internalSearchQuery}
                  onChange={(e) => setInternalSearchQuery(e.target.value)}
                  className="w-full pl-10 pr-4 py-2 border border-slate-200 rounded-lg shadow-sm focus:ring-2 focus:ring-red-500/35 focus:border-red-400"
                />
              </div>
            </div>
            {loadingInternal ? (
              <div className="p-8 text-center text-gray-500">Loading quotations...</div>
            ) : quotationsWithCosting.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                No sent quotations with costing sheets found. Create and send quotations first.
              </div>
            ) : (
              <div className="overflow-x-auto" style={{ scrollbarWidth: 'thin', scrollbarColor: 'var(--accent-text) var(--surface-sunken)' }}>
                <style>{`
                  .overflow-x-auto::-webkit-scrollbar {
                    height: 8px;
                  }
                  .overflow-x-auto::-webkit-scrollbar-track {
                    background: var(--surface-sunken);
                    border-radius: 4px;
                  }
                  .overflow-x-auto::-webkit-scrollbar-thumb {
                    background: var(--accent);
                    border-radius: 4px;
                  }
                  .overflow-x-auto::-webkit-scrollbar-thumb:hover {
                    background: var(--accent-deep);
                  }
                `}</style>
                <table className="w-full min-w-[1200px] text-xs">
                  <thead className="bg-gray-100 border-b border-gray-200">
                    <tr>
                      <th className="px-3 py-2 text-center text-[11px] font-bold text-gray-700 uppercase tracking-wider w-11">S.No</th>
                      <SortableTh label="Quotation ID" column="number" sort={internalSort} onSort={setInternalSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Client Name" column="client" sort={internalSort} onSort={setInternalSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Subject" column="subject" sort={internalSort} onSort={setInternalSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700 min-w-[140px]" />
                      <SortableTh label="Line Description" column="line" sort={internalSort} onSort={setInternalSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700 min-w-[180px]" />
                      <SortableTh label="Final Amount" column="amount" sort={internalSort} onSort={setInternalSort} align="right" className="px-3 py-2 text-right text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Created Date" column="date" sort={internalSort} onSort={setInternalSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <SortableTh label="Status" column="status" sort={internalSort} onSort={setInternalSort} className="px-3 py-2 text-left text-[11px] font-bold text-gray-700" />
                      <th className="px-3 py-2 text-center text-[11px] font-bold text-gray-700 uppercase tracking-wider">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-100">
                    {sortRows(quotationsWithCosting.filter((quotation) => {
                      if (!internalSearchQuery) return true;
                      const query = internalSearchQuery.toLowerCase();
                      const quotationNumber = quotation.quotation_number?.toLowerCase() || '';
                      const clientName = quotation.marketing_clients?.client_name?.toLowerCase() || '';
                      const subject = quotation.subject_title?.toLowerCase() || '';
                      const lineDesc = quotation.subject?.toLowerCase() || '';
                      return quotationNumber.includes(query) ||
                        clientName.includes(query) ||
                        subject.includes(query) ||
                        lineDesc.includes(query);
                    }), internalSort, (row, key) => {
                      if (key === "number") return row.quotation_number || "";
                      if (key === "client") return row.marketing_clients?.client_name || "";
                      if (key === "subject") return row.subject_title || "";
                      if (key === "line") return row.subject || "";
                      if (key === "amount") return Number(row.finalAmount) || 0;
                      if (key === "date") return row.internalQuotationCreatedDate || row.created_at || "";
                      if (key === "status") return row.status || "";
                      return "";
                    }).map((quotation, index, filteredArray) => {
                      const hasInternalData = quotation.subject_title || quotation.subject;
                      const isLastRow = index === filteredArray.length - 1;
                      return (
                        <tr key={quotation.id} className="hover:bg-purple-50/30 transition-colors" data-is-last-row={isLastRow}>
                          <td className="px-3 py-2 text-center tabular-nums text-gray-600">{index + 1}</td>
                          <td className="px-3 py-2">
                            <span className="text-xs font-semibold text-gray-900">{quotation.quotation_number}</span>
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-xs text-gray-700 font-medium">
                              {quotation.marketing_clients?.client_name || '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2 max-w-[180px]">
                            <span className="text-xs text-gray-800 line-clamp-2" title={quotation.subject_title || ''}>
                              {quotation.subject_title || '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2 max-w-[220px]">
                            <span className="text-xs text-gray-600 line-clamp-2" title={quotation.subject || ''}>
                              {quotation.subject || '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <span className="text-xs font-semibold text-gray-900">
                              {quotation.finalAmount > 0 
                                ? `₹${quotation.finalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                : '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-xs text-gray-600">
                              {quotation.internalQuotationCreatedDate 
                                ? formatDateDdMmYyyy(quotation.internalQuotationCreatedDate)
                                : quotation.created_at
                                ? formatDateDdMmYyyy(quotation.created_at)
                                : '-'}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className={`inline-flex px-2 py-0.5 text-[10px] font-semibold rounded-full ${
                              hasInternalData
                                ? 'bg-green-100 text-green-700 border border-green-200'
                                : quotation.status === 'Sent'
                                ? 'bg-red-100 text-red-800 border border-red-200'
                                : quotation.status === 'Draft'
                                ? 'bg-gray-100 text-gray-700 border border-gray-200'
                                : 'bg-yellow-100 text-yellow-700 border border-yellow-200'
                            }`}>
                              {hasInternalData ? 'Saved' : (quotation.status || 'Sent')}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {hasInternalData ? (
                                <>
                                  <button
                                    onClick={() => handleViewInternalQuotation(quotation.id)}
                                    className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors"
                                    title="View"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    onClick={() => handleEditInternalQuotation(quotation.id)}
                                    className="p-1.5 text-green-600 hover:bg-green-50 rounded transition-colors"
                                    title="Edit"
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    onClick={() => handleDeleteInternalQuotation(quotation.id)}
                                    className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors"
                                    title="Delete"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              ) : (
                                <button
                                  onClick={() => handleCreateInternalQuotation(quotation.id)}
                                  className="inline-flex items-center px-3 py-1 text-xs font-medium rounded-md text-white bg-red-600 hover:bg-red-700 transition-colors"
                                >
                                  Create Internal Quotation
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create/Edit Quotation Modal */}
      {showForm && (
        <QuotationForm
          isOpen={showForm}
          onClose={() => {
            setShowForm(false);
            setEditingQuotation(null);
            setSelectedQuotation(null);
            setActiveTab('list');
            fetchQuotations();
            fetchCostingSheets();
            fetchQuotationsWithCosting();
          }}
          quotation={editingQuotation}
          enquiryId={enquiryId}
          onSave={async () => {
            // Keep list tab visible under the modal; refresh after DB write
            setActiveTab('list');
            await new Promise((resolve) => setTimeout(resolve, 200));
            await fetchQuotations();
            await fetchEnquiries();
            await fetchCostingSheets();
            await fetchQuotationsWithCosting();
            if (enquiryId) {
              navigate('/app/marketing/quotation-tracker', { replace: true });
            }
          }}
        />
      )}

      {/* Costing Sheet functionality is now inline in the costing tab */}

      {/* Create Internal Quotation Modal */}
      {showInternalForm && (
        <InternalQuotationFormModal
          isOpen={showInternalForm}
          quotationId={selectedQuotationId}
          onClose={() => {
            setShowInternalForm(false);
            setSelectedQuotationId(null);
            fetchQuotationsWithCosting();
            fetchCostingSheets();
          }}
          onSave={() => {
            fetchQuotationsWithCosting();
            fetchCostingSheets();
            setShowInternalForm(false);
            setSelectedQuotationId(null);
          }}
        />
      )}


      {/* Revision Modal */}
      {showRevisionModal && selectedQuotationForRevision && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-7xl w-full max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="p-4 sm:p-6 border-b border-gray-200 flex justify-between items-center">
              <div>
                <h2 className="text-lg sm:text-xl font-semibold text-gray-900">
                  {selectedQuotationForRevision.nextRevisionNumber === 1 ? 'Create Revision' : `Add Revision ${selectedQuotationForRevision.nextRevisionNumber}`}
                </h2>
                <p className="text-xs sm:text-sm text-gray-600 mt-1">
                  Quotation: {selectedQuotationForRevision.quotation_number} → {selectedQuotationForRevision.quotation_number}/R{selectedQuotationForRevision.nextRevisionNumber || 1}
                </p>
              </div>
              <button
                onClick={() => {
                  setShowRevisionModal(false);
                  setSelectedQuotationForRevision(null);
                  setRevisionCostingSheetId(null);
                  fetchQuotations();
                  fetchCostingSheets();
                  fetchQuotationsWithCosting();
                }}
                className="p-2 hover:bg-gray-100 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleRevisionSubmit} className="p-4 sm:p-6">
              <div className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Upcoming Date (Follow-up Date) <span className="text-red-500">*</span>
                    </label>
                    <FormDateInput value={revisionFormData.upcoming_date} onChange={(e) => setRevisionFormData({ ...revisionFormData, upcoming_date: e.target.value })}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                      required
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      This date will auto-sync with the follow-up planner
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Status <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={revisionFormData.status}
                      onChange={(e) => setRevisionFormData({ ...revisionFormData, status: e.target.value })}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                      required
                    >
                      <option value="Pending">Pending</option>
                      <option value="Completed">Completed</option>
                      <option value="Overdue">Overdue</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Remarks / Description <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    value={revisionFormData.remarks}
                    onChange={(e) => setRevisionFormData({ ...revisionFormData, remarks: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    rows={3}
                    placeholder="Enter revision details, client feedback, or any remarks..."
                    required
                  />
                </div>

                {/* Costing Sheet */}
                <div className="border-t border-gray-200 pt-6">
                  <h3 className="text-md font-semibold text-gray-900 mb-4">Costing Sheet</h3>
                  <ExcelCostingSheet
                    quotationId={selectedQuotationForRevision.id}
                    costingSheetId={revisionCostingSheetId}
                    onCostingChange={(total) => {
                      // Update revision total if needed
                    }}
                    onSaveSuccess={() => {
                      // Refresh costing sheet ID after save
                      if (selectedQuotationForRevision.id) {
                        supabase
                          .from('marketing_costing_sheets')
                          .select('id')
                          .eq('quotation_id', selectedQuotationForRevision.id)
                          .order('created_at', { ascending: false })
                          .limit(1)
                          .maybeSingle()
                          .then(({ data }) => {
                            if (data) setRevisionCostingSheetId(data.id);
                          });
                      }
                    }}
                    isViewMode={false}
                  />
                </div>
              </div>

              <div className="flex justify-end space-x-3 mt-6 pt-6 border-t border-gray-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowRevisionModal(false);
                    setSelectedQuotationForRevision(null);
                    setRevisionCostingSheetId(null);
                  }}
                  className="px-6 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors"
                >
                  Save Revision
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Revision History Modal */}
      {showRevisionHistory && selectedQuotationForRevision && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="p-4 sm:p-6 border-b border-gray-200 flex justify-between items-center">
              <div>
                <h2 className="text-lg sm:text-xl font-semibold text-gray-900">Revision History</h2>
                <p className="text-xs sm:text-sm text-gray-600 mt-1">
                  Quotation: {selectedQuotationForRevision.quotation_number}
                </p>
              </div>
              <button
                onClick={() => {
                  setShowRevisionHistory(false);
                  setSelectedQuotationForRevision(null);
                  setRevisionHistory([]);
                }}
                className="p-2 hover:bg-gray-100 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 sm:p-6 space-y-4">
              {revisionHistory.length > 0 ? (
                revisionHistory.map((revision) => {
                  // Completed revisions: gray/blue color
                  // Active/working revision: different color (purple/orange)
                  const isCompleted = revision.status === 'Completed';
                  const isActive = revision.isActive && !isCompleted;
                  
                  return (
                    <div 
                      key={revision.id} 
                      className={`border-l-4 pl-4 py-3 rounded-r-lg transition-colors ${
                        isActive 
                          ? 'border-orange-500 bg-orange-50 hover:bg-orange-100' 
                          : isCompleted
                          ? 'border-gray-400 bg-gray-50 hover:bg-gray-100'
                          : 'border-purple-500 bg-purple-50 hover:bg-purple-100'
                      }`}
                    >
                      <div className="flex justify-between items-start">
                        <div className="flex-1">
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center space-x-2">
                              <span className="font-semibold text-gray-900">
                                Revision {revision.revision_number}
                              </span>
                              {isActive && (
                                <span className="px-2 py-1 text-xs rounded-full bg-orange-200 text-orange-800 font-medium">
                                  Active
                                </span>
                              )}
                              <span className={`px-2 py-1 text-xs rounded-full ${
                                revision.status === 'Completed' ? 'bg-green-100 text-green-800' :
                                revision.status === 'Overdue' ? 'bg-red-100 text-red-800' :
                                'bg-yellow-100 text-yellow-800'
                              }`}>
                                {revision.status}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={async () => {
                                  // Fetch the quotation with revision number to edit
                                  const baseNumber = selectedQuotationForRevision.quotation_number.split('/R')[0];
                                  const revisionQuotationNumber = `${baseNumber}/R${revision.revision_number}`;
                                  
                                  const { data: revisionQuotation } = await supabase
                                    .from('marketing_quotations')
                                    .select(`
                                      *,
                                      marketing_enquiries:enquiry_id (id, enquiry_number),
                                      marketing_clients:client_id (id, client_name, contact_email)
                                    `)
                                    .eq('quotation_number', revisionQuotationNumber)
                                    .maybeSingle();
                                  
                                  // If revision quotation exists, edit it; otherwise edit base quotation
                                  const quotationToEdit = revisionQuotation || selectedQuotationForRevision;
                                  
                                  setShowRevisionHistory(false);
                                  setSelectedQuotationForRevision(null);
                                  handleEdit(quotationToEdit);
                                }}
                                className="px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors flex items-center gap-1.5 shadow-sm"
                                title="Edit Revision"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                                <span>Edit</span>
                              </button>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm text-gray-600 mb-3">
                            <div>
                              <span className="font-medium text-gray-500">Date:</span>
                              <div className="text-gray-900 font-semibold mt-0.5">
                                {formatDateDdMmYyyy(revision.created_at)}
                              </div>
                            </div>
                            <div>
                              <span className="font-medium text-gray-500">Upcoming Date:</span>
                              <div className="text-gray-900 font-semibold mt-0.5">
                                {formatDateDdMmYyyy(revision.revision_date)}
                              </div>
                            </div>
                            <div>
                              <span className="font-medium text-gray-500">Total Amount:</span>
                              <div className="text-gray-900 font-semibold mt-0.5">
                                {revision.revision_quotation?.final_amount 
                                  ? `₹${parseFloat(revision.revision_quotation.final_amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                  : '-'}
                              </div>
                            </div>
                          </div>
                          <div className="mt-3 p-3 bg-gray-50 rounded-lg border border-gray-200">
                            <div className="text-xs font-medium text-gray-500 mb-1">Remarks / Message:</div>
                            <p className="text-sm text-gray-700">
                              {revision.remarks || 'No remarks provided'}
                            </p>
                          </div>
                          {revision.revision_quotation?.quotation_number && (
                            <div className="mt-2 text-xs text-gray-500">
                              Revision Quotation: <span className="font-semibold text-gray-700">{revision.revision_quotation.quotation_number}</span>
                            </div>
                          )}
                          <p className="text-xs text-gray-500 mt-2">
                            Created by: {revision.created_by_user?.email || 'System'}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <p className="text-gray-500 text-center py-8">No revision history found</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* View Quotation Modal */}
      {showViewModal && viewingQuotation && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="p-4 sm:p-6 border-b border-gray-200 flex justify-between items-center sticky top-0 bg-white z-10">
              <h2 className="text-lg sm:text-xl font-semibold text-gray-900">Quotation Details</h2>
              <button
                onClick={() => {
                  setShowViewModal(false);
                  setViewingQuotation(null);
                }}
                className="p-2 hover:bg-gray-100 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 sm:p-6 space-y-6">
              {/* Basic Information */}
              <div className="bg-gray-50 rounded-lg p-4">
                <h3 className="text-md font-semibold text-gray-900 mb-4">Basic Information</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Quotation Number</p>
                    <p className="font-medium text-gray-900">{viewingQuotation.quotation_number}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Date</p>
                    <p className="font-medium text-gray-900">{formatDateDdMmYyyy(viewingQuotation.quotation_date)}</p>
                  </div>
                  {viewingQuotation.valid_until && (
                    <div>
                      <p className="text-sm text-gray-600 mb-1">Valid Until</p>
                      <p className="font-medium text-gray-900">{formatDateDdMmYyyy(viewingQuotation.valid_until)}</p>
                    </div>
                  )}
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Client</p>
                    <p className="font-medium text-gray-900">{viewingQuotation.marketing_clients?.client_name || '-'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Status</p>
                    <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${
                      viewingQuotation.status === 'Sent' ? 'bg-slate-100 text-slate-800' :
                      viewingQuotation.status === 'Draft' ? 'bg-gray-100 text-gray-800' :
                      viewingQuotation.status === 'Approved' ? 'bg-green-100 text-green-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {viewingQuotation.status}
                    </span>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Revision Number</p>
                    <p className="font-medium text-gray-900">{viewingQuotation.revision_number || 1}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">GST Type</p>
                    <p className="font-medium text-gray-900">{viewingQuotation.gst_type || 'IGST'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">GST Percentage</p>
                    <p className="font-medium text-gray-900">{viewingQuotation.gst_percentage || 18}%</p>
                  </div>
                  {viewingQuotation.follow_up_date && (
                    <div>
                      <p className="text-sm text-gray-600 mb-1">Follow-up Date</p>
                      <p className="font-medium text-gray-900">{formatDateDdMmYyyy(viewingQuotation.follow_up_date)}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Financial Summary */}
              <div className="bg-gray-50 rounded-lg p-4">
                <h3 className="text-md font-semibold text-gray-900 mb-4">Financial Summary</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Subtotal</p>
                    <p className="text-lg font-semibold text-gray-900">
                      ₹{parseFloat(viewingQuotation.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">GST Amount</p>
                    <p className="text-lg font-semibold text-gray-900">
                      ₹{parseFloat(viewingQuotation.gst_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 mb-1">Final Amount</p>
                    <p className="text-xl font-bold text-purple-600">
                      ₹{parseFloat(viewingQuotation.final_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                </div>
              </div>

              {/* Costing Sheet Table */}
              {viewingQuotation.costingSheet?.costing_data && (
                <div className="bg-white border border-gray-200 rounded-lg p-4">
                  <h3 className="text-md font-semibold text-gray-900 mb-4">Costing Sheet</h3>
                  <div className="overflow-x-auto">
                    {(() => {
                      try {
                        const costingData = typeof viewingQuotation.costingSheet.costing_data === 'string' 
                          ? JSON.parse(viewingQuotation.costingSheet.costing_data)
                          : viewingQuotation.costingSheet.costing_data;
                        
                        if (costingData.items && costingData.items.length > 0 && costingData.costHeads && costingData.costHeads.length > 0) {
                          return (
                            <table className="w-full text-sm border-collapse">
                              <thead>
                                <tr className="bg-gray-100">
                                  <th className="border border-gray-300 px-3 py-2 text-left font-semibold">Item</th>
                                  {costingData.costHeads.map((head) => (
                                    <th key={head.id} className="border border-gray-300 px-3 py-2 text-right font-semibold">
                                      {head.label}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {costingData.items.map((item, idx) => (
                                  <tr key={item.id || idx} className="hover:bg-gray-50">
                                    <td className="border border-gray-300 px-3 py-2 font-medium">{item.name || `Item ${idx + 1}`}</td>
                                    {costingData.costHeads.map((head) => {
                                      const cellValue = costingData[`${item.id}_${head.id}`] || '';
                                      return (
                                        <td key={head.id} className="border border-gray-300 px-3 py-2 text-right">
                                          {head.isCalculated || head.id === 'final_price' || head.id === 'quotation_rate' || head.id === 'margin_amount' || head.id === 'total_cost'
                                            ? `₹${parseFloat(cellValue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
                                            : cellValue ? `₹${parseFloat(cellValue).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` : '-'}
                                        </td>
                                      );
                                    })}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          );
                        }
                        return null;
                      } catch (e) {
                        console.error('Error parsing costing data:', e);
                        return <p className="text-gray-500">Unable to display costing sheet data</p>;
                      }
                    })()}
                  </div>
                </div>
              )}

              {/* Quotation Items */}
              {quotationItems.length > 0 && (
                <div className="bg-white border border-gray-200 rounded-lg p-4">
                  <h3 className="text-md font-semibold text-gray-900 mb-4">Quotation Items</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-gray-100">
                          <th className="border border-gray-300 px-3 py-2 text-left font-semibold">Description</th>
                          <th className="border border-gray-300 px-3 py-2 text-right font-semibold">Quantity</th>
                          <th className="border border-gray-300 px-3 py-2 text-right font-semibold">Unit Price</th>
                          <th className="border border-gray-300 px-3 py-2 text-right font-semibold">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {quotationItems.map((item) => (
                          <tr key={item.id} className="hover:bg-gray-50">
                            <td className="border border-gray-300 px-3 py-2">{item.item_description}</td>
                            <td className="border border-gray-300 px-3 py-2 text-right">{item.quantity}</td>
                            <td className="border border-gray-300 px-3 py-2 text-right">
                              ₹{parseFloat(item.unit_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </td>
                            <td className="border border-gray-300 px-3 py-2 text-right font-medium">
                              ₹{parseFloat(item.total_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Description/Payment Terms */}
              {viewingQuotation.payment_terms && (
                <div className="bg-white border border-gray-200 rounded-lg p-4">
                  <h3 className="text-md font-semibold text-gray-900 mb-2">Description</h3>
                  <p className="text-sm text-gray-700 whitespace-pre-wrap">{viewingQuotation.payment_terms}</p>
                </div>
              )}

              {/* Terms and Conditions */}
              {viewingQuotation.terms_and_conditions && (
                <div className="bg-white border border-gray-200 rounded-lg p-4">
                  <h3 className="text-md font-semibold text-gray-900 mb-2">Terms and Conditions</h3>
                  <p className="text-sm text-gray-700 whitespace-pre-wrap">{viewingQuotation.terms_and_conditions}</p>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap gap-3 pt-4 border-t border-gray-200">
                <button
                  onClick={() => fetchRevisionHistory(viewingQuotation.id)}
                  className="flex items-center space-x-2 px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors"
                >
                  <History className="w-4 h-4" />
                  <span>View Revision History</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </PageShell>
  );
};

export default QuotationTracker;

