import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { X, Plus, Edit2, Trash2, MoreVertical, Download, Eye, FileText, ArrowRight, Search, Calendar, Users, MapPin, UserPlus, RotateCcw } from 'lucide-react';
import { exportToExcel } from './utils/excelExport';
import DateRangeCalendar from './components/DateRangeCalendar';
import { parseIndianNumber } from './utils/numberFormat';
import NumberInput from './components/NumberInput';
import { formatDateDdMmYyyy } from '../../utils/dateDisplay';
import { isValidDateInputValue, normalizeDateInputValue, resolveNativeDateInputChange } from '../../utils/dateInput';
import FormDateInput from "../../components/FormDateInput";

import {
  parseCommaSeparatedEmails,
  parseEnquirySecondaryEmails,
} from './utils/marketingQuotationUtils';
import { toast } from '../../lib/toast';
import {
  WORKING_COST_SHEET_OPTIONS,
  normalizeWorkingCostSheetType,
  workingCostSheetLabel,
} from './utils/workingCostSheets';
import WorkingCostSheetFilter from './components/WorkingCostSheetFilter';
import { confirmDialog } from "../../lib/dialog";
import { MK_TH, MK_TH_ACTIONS, MK_TH_SR, SortableTh, sortRows } from "./components/tableSort";
import {
  displayEnquiryLifecycleStatus,
  enquiryLifecycleBadgeClass,
  enquiryStatusFromQuotationStatus,
} from "./lib/quotationEnquiryStatus";

const DOCUMENTS_BUCKET = 'marketing-documents';
const ENQUIRY_DOCUMENTS_TABLE = 'marketing_enquiry_documents';

/** Optional columns that may be missing on older production DBs. */
const OPTIONAL_ENQUIRY_WRITE_COLUMNS = [
  'contact_emails',
  'assigned_to_ids',
  'assigned_to_custom_names',
  'cost_sheet_type',
];

function isMissingColumnError(error, column) {
  const msg = String(error?.message || '');
  return msg.includes(`'${column}'`) && (msg.includes('schema cache') || msg.includes('Could not find'));
}

function omitNullOptionalColumns(payload) {
  const next = { ...payload };
  OPTIONAL_ENQUIRY_WRITE_COLUMNS.forEach((col) => {
    if (next[col] == null) delete next[col];
  });
  return next;
}

/** Enquiry ids that already have a purchase order, directly or through a quotation. */
async function loadEnquiryIdsWithPurchaseOrder() {
  const closed = new Set();
  const { data: contracts, error } = await supabase
    .from('marketing_contracts')
    .select('enquiry_id, quotation_id');
  if (error) {
    console.error('Error loading purchase orders for enquiry status:', error);
    return closed;
  }

  const quotationIds = [];
  (contracts || []).forEach((row) => {
    if (row.enquiry_id) closed.add(row.enquiry_id);
    if (row.quotation_id) quotationIds.push(row.quotation_id);
  });

  for (let index = 0; index < quotationIds.length; index += 150) {
    const slice = quotationIds.slice(index, index + 150);
    const { data: quotations, error: quotationError } = await supabase
      .from('marketing_quotations')
      .select('enquiry_id')
      .in('id', slice);
    if (quotationError) {
      console.error('Error matching quotations to enquiries:', quotationError);
      continue;
    }
    (quotations || []).forEach((row) => {
      if (row.enquiry_id) closed.add(row.enquiry_id);
    });
  }

  return closed;
}

const EnquiryMaster = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [enquiries, setEnquiries] = useState([]);
  const [clients, setClients] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingEnquiry, setViewingEnquiry] = useState(null);
  const [editingEnquiry, setEditingEnquiry] = useState(null);
  const [menuOpen, setMenuOpen] = useState(null);
  const [formData, setFormData] = useState({
    enquiry_date: new Date().toISOString().split('T')[0],
    source: 'Email',
    client_id: '',
    contact_person: '',
    contact_number: '',
    contact_email: '',
    secondary_emails: '',
    site_location: '',
    description: '',
    estimated_value: '',
    expected_closing_date: '',
    status: 'New',
    assigned_to_ids: [],
    assigned_to_custom_names: [],
    cost_sheet_type: '',
  });
  const [customNamesOptions, setCustomNamesOptions] = useState([]);
  const [showAddNameInput, setShowAddNameInput] = useState(false);
  const [newCustomName, setNewCustomName] = useState('');
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [existingDocuments, setExistingDocuments] = useState([]);
  const [documentsToRemove, setDocumentsToRemove] = useState([]);
  const [dateRange, setDateRange] = useState({
    startDate: searchParams.get('startDate') || '',
    endDate: searchParams.get('endDate') || '',
  });
  const [currentPage, setCurrentPage] = useState(1);
  const [tableSort, setTableSort] = useState({ key: "", dir: "asc" });
  const [itemsPerPage, setItemsPerPage] = useState(20);
  const [searchQuery, setSearchQuery] = useState('');
  const [costSheetFilter, setCostSheetFilter] = useState('');
  const [showCalendar, setShowCalendar] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [viewingBrokenImageIds, setViewingBrokenImageIds] = useState(new Set());
  const [documentsLoadError, setDocumentsLoadError] = useState(null);

  const handleDateInputChange = (field, event) => {
    setFormData((prev) => {
      const value = resolveNativeDateInputChange(event, prev[field]);
      if (!isValidDateInputValue(value)) return prev;
      return { ...prev, [field]: normalizeDateInputValue(value) };
    });
  };

  useEffect(() => {
    fetchEnquiries();
    fetchClients();
    fetchUsers();
    fetchAssignedCustomNames();
    setCurrentPage(1); // Reset to first page when filter changes
  }, [dateRange]);

  const fetchEnquiries = async () => {
    try {
      setLoading(true);
      let query = supabase
        .from('marketing_enquiries')
        .select(`
          *,
          marketing_clients:client_id (id, client_name)
        `)
        .order('created_at', { ascending: false });

      if (dateRange.startDate && dateRange.endDate) {
        query = query
          .gte('enquiry_date', dateRange.startDate)
          .lte('enquiry_date', dateRange.endDate);
      } else if (dateRange.startDate) {
        query = query.gte('enquiry_date', dateRange.startDate);
      } else if (dateRange.endDate) {
        query = query.lte('enquiry_date', dateRange.endDate);
      }

      const { data, error } = await query;

      if (error) throw error;
      const closedEnquiryIds = await loadEnquiryIdsWithPurchaseOrder();
      const rows = data || [];
      const enquiryIds = rows.map((row) => row.id).filter(Boolean);
      let latestQuoteByEnquiry = new Map();
      if (enquiryIds.length) {
        const { data: quotes, error: quoteError } = await supabase
          .from('marketing_quotations')
          .select('enquiry_id, status, updated_at')
          .in('enquiry_id', enquiryIds)
          .order('updated_at', { ascending: false });
        if (quoteError) {
          console.error('Error loading quotation statuses for enquiries:', quoteError);
        } else {
          for (const quote of quotes || []) {
            if (!quote?.enquiry_id || latestQuoteByEnquiry.has(quote.enquiry_id)) continue;
            latestQuoteByEnquiry.set(quote.enquiry_id, quote.status);
          }
        }
      }
      setEnquiries(rows.map((enquiry) => {
        const closed = closedEnquiryIds.has(enquiry.id);
        const fromQuote = enquiryStatusFromQuotationStatus(latestQuoteByEnquiry.get(enquiry.id));
        const lifecycleStatus = closed
          ? 'Closed'
          : fromQuote || displayEnquiryLifecycleStatus({ ...enquiry, enquiryPoStatus: 'Open' });
        return {
          ...enquiry,
          enquiryPoStatus: closed ? 'Closed' : 'Open',
          enquiryLifecycleStatus: lifecycleStatus,
        };
      }));
      setLoading(false);
    } catch (error) {
      console.error('Error fetching enquiries:', error);
      setLoading(false);
    }
  };

  const fetchClients = async () => {
    try {
      const { data } = await supabase
        .from('marketing_clients')
        .select('id, client_name, primary_contact_person, contact_number, contact_numbers, contact_email, contact_emails, street_address, city, state, country')
        .order('client_name');
      setClients(data || []);
    } catch (error) {
      console.error('Error fetching clients:', error);
    }
  };

  // When client is selected in New Enquiry form, auto-populate contact and address from Client Master
  const handleClientChange = (clientId) => {
    if (!clientId) {
      setFormData((prev) => ({
        ...prev,
        client_id: '',
        contact_person: '',
        contact_number: '',
        contact_email: '',
        secondary_emails: '',
        site_location: '',
      }));
      return;
    }
    const client = clients.find((c) => c.id === clientId);
    if (!client) {
      setFormData((prev) => ({ ...prev, client_id: clientId }));
      return;
    }
    // Collect ALL phone numbers from client (single or array/JSON)
    let contactNumbers = [];
    if (client.contact_numbers) {
      try {
        const parsed = typeof client.contact_numbers === 'string' ? JSON.parse(client.contact_numbers) : client.contact_numbers;
        contactNumbers = Array.isArray(parsed) ? parsed.filter(Boolean) : [parsed].filter(Boolean);
      } catch (e) {
        contactNumbers = [client.contact_numbers].filter(Boolean);
      }
    }
    if (contactNumbers.length === 0 && client.contact_number) {
      contactNumbers = [client.contact_number];
    }
    const contactNumber = contactNumbers.join(', ');

    // Collect ALL emails from client (single or array/JSON)
    let contactEmails = [];
    if (client.contact_emails) {
      try {
        const parsed = typeof client.contact_emails === 'string' ? JSON.parse(client.contact_emails) : client.contact_emails;
        contactEmails = Array.isArray(parsed) ? parsed.filter(Boolean) : [parsed].filter(Boolean);
      } catch (e) {
        contactEmails = [client.contact_emails].filter(Boolean);
      }
    }
    if (contactEmails.length === 0 && client.contact_email) {
      contactEmails = [client.contact_email];
    }
    const primaryEmail = contactEmails[0] || '';
    const secondaryEmail = contactEmails.slice(1).join(', ');

    const addressParts = [client.street_address, client.city, client.state, client.country].filter(Boolean);
    const siteLocation = addressParts.length > 0 ? addressParts.join(', ') : '';
    setFormData((prev) => ({
      ...prev,
      client_id: clientId,
      contact_person: client.primary_contact_person || prev.contact_person,
      contact_number: contactNumber || prev.contact_number,
      contact_email: primaryEmail || prev.contact_email,
      secondary_emails: secondaryEmail || prev.secondary_emails,
      site_location: siteLocation || prev.site_location,
    }));
  };

  const fetchUsers = async () => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, username')
        .order('username', { ascending: true, nullsFirst: false });
      if (error) throw error;
      setUsers(data || []);
    } catch (error) {
      console.error('Error fetching users:', error);
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        setUsers([{ id: user.id, email: user.email || '', username: user.user_metadata?.full_name || user.email?.split('@')[0] || 'Me' }]);
      } else {
        setUsers([]);
      }
    }
  };

  const fetchAssignedCustomNames = async () => {
    try {
      const { data } = await supabase
        .from('marketing_enquiries')
        .select('assigned_to_name, assigned_to_custom_names');
      const names = new Set();
      (data || []).forEach((row) => {
        if (row.assigned_to_name?.trim()) names.add(row.assigned_to_name.trim());
        if (row.assigned_to_custom_names && Array.isArray(row.assigned_to_custom_names)) {
          row.assigned_to_custom_names.forEach((n) => n?.trim() && names.add(n.trim()));
        } else if (row.assigned_to_custom_names && typeof row.assigned_to_custom_names === 'string') {
          try {
            const arr = JSON.parse(row.assigned_to_custom_names);
            if (Array.isArray(arr)) arr.forEach((n) => n?.trim() && names.add(n.trim()));
          } catch (_) {}
        }
      });
      setCustomNamesOptions(Array.from(names).sort());
    } catch (_) {
      setCustomNamesOptions([]);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    // Prevent duplicate submissions
    if (submitting) {
      return;
    }
    
    try {
      setSubmitting(true);
      const { data: { user } } = await supabase.auth.getUser();
      
      // Generate unique enquiry number - always uses MAX number for year (never reuses deleted numbers)
      const currentYear = new Date().getFullYear();
      
      // Get ALL enquiries for current year and find MAXIMUM number
      // This ensures we never reuse numbers even if enquiries are deleted
      const { data: allEnquiries, error: fetchError } = await supabase
        .from('marketing_enquiries')
        .select('enquiry_number')
        .like('enquiry_number', `ENQ/${currentYear}/%`);

      // Handle error
      if (fetchError && fetchError.code !== 'PGRST116') {
        console.error('Error fetching enquiries:', fetchError);
      }

      let maxNumber = 0;
      if (allEnquiries && allEnquiries.length > 0) {
        // Extract numeric part from each enquiry number and find maximum
        allEnquiries.forEach(enquiry => {
          if (enquiry.enquiry_number) {
            const parts = enquiry.enquiry_number.split('/');
            if (parts.length >= 3) {
              const num = parseInt(parts[2], 10);
              if (!isNaN(num) && num > maxNumber) {
                maxNumber = num;
              }
            }
          }
        });
      }

      // Generate next number from maximum
      const enquiryNumber = `ENQ/${currentYear}/${String(maxNumber + 1).padStart(4, '0')}`;

      const costSheetType = normalizeWorkingCostSheetType(formData.cost_sheet_type);
      if (!costSheetType) {
        toast.warning('Select a working cost sheet', 'Choose Domestic Procurement or International Procurement.');
        return;
      }

      const assignedIds = Array.isArray(formData.assigned_to_ids) ? formData.assigned_to_ids.filter(Boolean) : [];
      const assignedNames = Array.isArray(formData.assigned_to_custom_names) ? formData.assigned_to_custom_names.map((n) => (n || '').trim()).filter(Boolean) : [];

      const primaryFromField = parseCommaSeparatedEmails(formData.contact_email);
      const primaryEmail = (primaryFromField[0] || '').trim() || null;
      const secondaryFromPrimary = primaryFromField.slice(1);
      const secondaryFromInput = parseCommaSeparatedEmails(formData.secondary_emails);
      const secondaryEmails = [...secondaryFromPrimary, ...secondaryFromInput]
        .map((email) => email.trim())
        .filter(Boolean)
        .filter((email, index, arr) => {
          const lower = email.toLowerCase();
          return (
            lower !== (primaryEmail || '').toLowerCase() &&
            arr.findIndex((e) => e.toLowerCase() === lower) === index
          );
        });

      // marketing_enquiries has contact_email only (no contact_emails column in production).
      // Keep secondary addresses in contact_email as comma-separated values.
      const contactEmailStored =
        [primaryEmail, ...secondaryEmails].filter(Boolean).join(', ') || null;

      const enquiryPayload = {
        enquiry_date: formData.enquiry_date || null,
        source: formData.source || 'Email',
        client_id: formData.client_id || null,
        contact_person: (formData.contact_person || '').trim() || null,
        contact_number: (formData.contact_number || '').trim() || null,
        contact_email: contactEmailStored,
        site_location: (formData.site_location || '').trim() || null,
        description: (formData.description || '').trim() || null,
        estimated_value: formData.estimated_value ? parseIndianNumber(String(formData.estimated_value)) : null,
        expected_closing_date: formData.expected_closing_date || null,
        status: formData.status || 'New',
        cost_sheet_type: costSheetType,
        assigned_to: assignedIds[0] || null,
        assigned_to_name: assignedNames[0] || null,
      };

      // Only send optional columns when they have values (or clear secondary emails on edit).
      // Production may not have contact_emails yet — sending null still fails PostgREST schema cache.
      if (secondaryEmails.length > 0) {
        enquiryPayload.contact_emails = JSON.stringify(secondaryEmails);
      } else if (editingEnquiry) {
        enquiryPayload.contact_emails = null;
      }
      if (assignedIds.length > 0) {
        enquiryPayload.assigned_to_ids = assignedIds;
      } else if (editingEnquiry) {
        enquiryPayload.assigned_to_ids = null;
      }
      if (assignedNames.length > 0) {
        enquiryPayload.assigned_to_custom_names = assignedNames;
      } else if (editingEnquiry) {
        enquiryPayload.assigned_to_custom_names = null;
      }

      const saveEnquiryRow = async (payload) => {
        let current = editingEnquiry ? { ...payload } : omitNullOptionalColumns(payload);
        const dropped = [];
        for (let attempt = 0; attempt < OPTIONAL_ENQUIRY_WRITE_COLUMNS.length + 1; attempt += 1) {
          const result = editingEnquiry
            ? await supabase
                .from('marketing_enquiries')
                .update(current)
                .eq('id', editingEnquiry.id)
                .select()
                .single()
            : await supabase
                .from('marketing_enquiries')
                .insert([current])
                .select()
                .single();

          if (!result.error) return { data: result.data, dropped };

          const missingCol = OPTIONAL_ENQUIRY_WRITE_COLUMNS.find(
            (col) => isMissingColumnError(result.error, col) && Object.prototype.hasOwnProperty.call(current, col)
          );
          if (!missingCol) throw result.error;
          console.warn(`Column ${missingCol} missing on marketing_enquiries; retrying without it.`);
          dropped.push(missingCol);
          const { [missingCol]: _removed, ...rest } = current;
          current = rest;
        }
        throw new Error('Could not save enquiry');
      };

      let enquiryId;
      let droppedColumns = [];
      if (editingEnquiry) {
        const saved = await saveEnquiryRow({
          ...enquiryPayload,
          updated_by: user.id,
          updated_at: new Date().toISOString(),
        });
        enquiryId = saved.data.id;
        droppedColumns = saved.dropped;
      } else {
        // Duplicate prevention: same core details should not create a new enquiry id.
        // We check only "identity" fields (not status/assignee/estimated value) so repeated clicks or
        // repeated submissions of the same enquiry are blocked.
        let dupQuery = supabase
          .from('marketing_enquiries')
          .select('id, enquiry_number')
          .limit(1);

        const dupFields = {
          enquiry_date: enquiryPayload.enquiry_date,
          source: enquiryPayload.source,
          client_id: enquiryPayload.client_id,
          contact_person: enquiryPayload.contact_person,
          contact_number: enquiryPayload.contact_number,
          contact_email: enquiryPayload.contact_email,
          site_location: enquiryPayload.site_location,
          description: enquiryPayload.description,
        };

        Object.entries(dupFields).forEach(([key, value]) => {
          if (value == null || value === '') {
            dupQuery = dupQuery.is(key, null);
          } else {
            dupQuery = dupQuery.eq(key, value);
          }
        });

        const { data: existingDup, error: dupError } = await dupQuery;
        if (dupError) {
          console.error('Duplicate enquiry check failed:', dupError);
        }
        if (existingDup && existingDup.length > 0) {
          toast.warning("Validation", "An enquiry already exists with the same details");
          return;
        }

        const saved = await saveEnquiryRow({
          ...enquiryPayload,
          enquiry_number: enquiryNumber,
          created_by: user.id,
          updated_by: user.id,
        });
        enquiryId = saved.data.id;
        droppedColumns = saved.dropped;
      }

      if (droppedColumns.includes('cost_sheet_type')) {
        toast.warning(
          'Working cost sheet was not stored',
          'The enquiry saved, but the database is missing the cost sheet field. Apply the latest database update and edit this enquiry again.'
        );
      }

      let uploadFailed = 0;
      if (uploadedFiles.length > 0 && enquiryId) {
        for (const file of uploadedFiles) {
          const fileExt = (file.name.split('.').pop() || '').toLowerCase();
          const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const fileName = `${Date.now()}_${safeName}`;
          const filePath = `enquiries/${enquiryId}/${fileName}`;

          const { error: uploadError } = await supabase.storage
            .from(DOCUMENTS_BUCKET)
            .upload(filePath, file, { upsert: false });

          if (uploadError) {
            console.error('Storage upload failed:', file.name, uploadError);
            uploadFailed += 1;
            continue;
          }

          const { error: docError } = await supabase.from(ENQUIRY_DOCUMENTS_TABLE).insert([{
            enquiry_id: enquiryId,
            file_name: file.name,
            file_path: filePath,
            file_type: fileExt,
            file_size: file.size ?? null,
            uploaded_by: user.id,
          }]);

          if (docError) {
            console.error('Document record insert failed:', file.name, docError);
            uploadFailed += 1;
          }
        }
        if (uploadFailed > 0) {
          toast.error("Save failed", `Could not save ${uploadFailed} file(s). Error: ${uploadFailed === uploadedFiles.length ? 'Check that table "' + ENQUIRY_DOCUMENTS_TABLE + '" exists (run marketing_enquiry_documents_schema.sql) and storage bucket "' + DOCUMENTS_BUCKET + '" exists.' : 'See console.'}`);
        }
      }

      if (documentsToRemove.length > 0 && enquiryId) {
        for (const docId of documentsToRemove) {
          const doc = existingDocuments.find((d) => d.id === docId);
          if (doc?.file_path) {
            try {
              await supabase.storage.from(DOCUMENTS_BUCKET).remove([doc.file_path]);
            } catch (storageErr) {
              console.warn('Storage delete failed (file may remain):', doc.file_path, storageErr);
            }
          }
          const { error: delError } = await supabase
            .from(ENQUIRY_DOCUMENTS_TABLE)
            .delete()
            .eq('id', docId);
          if (delError) console.error('Document row delete failed:', docId, delError);
        }
      }

      setShowForm(false);
      setEditingEnquiry(null);
      setUploadedFiles([]);
      setExistingDocuments([]);
      setDocumentsToRemove([]);
      setFormData({
        enquiry_date: new Date().toISOString().split('T')[0],
        source: 'Email',
        client_id: '',
        contact_person: '',
        contact_number: '',
        contact_email: '',
        secondary_emails: '',
        site_location: '',
        description: '',
        estimated_value: '',
        expected_closing_date: '',
        status: 'New',
        assigned_to_ids: [],
        assigned_to_custom_names: [],
        cost_sheet_type: '',
      });
      setShowAddNameInput(false);
      setNewCustomName('');
      fetchEnquiries();
      fetchAssignedCustomNames();
    } catch (error) {
      console.error('Error saving enquiry:', error);
      toast.error("Error saving enquiry", error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEdit = async (enquiry) => {
    if (enquiry.is_converted_to_quotation) {
      toast.warning("Cannot edit", "Cannot edit enquiry that has been converted to quotation");
      return;
    }
    setDocumentsToRemove([]);
    setEditingEnquiry(enquiry);
    let ids = [];
    let names = [];
    if (enquiry.assigned_to_ids) {
      ids = Array.isArray(enquiry.assigned_to_ids) ? [...enquiry.assigned_to_ids] : (typeof enquiry.assigned_to_ids === 'string' ? (() => { try { const p = JSON.parse(enquiry.assigned_to_ids); return Array.isArray(p) ? p : []; } catch (_) { return []; } })() : []);
    } else if (enquiry.assigned_to) {
      ids = [enquiry.assigned_to];
    }
    if (enquiry.assigned_to_custom_names) {
      names = Array.isArray(enquiry.assigned_to_custom_names) ? [...enquiry.assigned_to_custom_names] : (typeof enquiry.assigned_to_custom_names === 'string' ? (() => { try { const p = JSON.parse(enquiry.assigned_to_custom_names); return Array.isArray(p) ? p : []; } catch (_) { return []; } })() : []);
    } else if (enquiry.assigned_to_name?.trim()) {
      names = [enquiry.assigned_to_name.trim()];
    }
    const legacyEmails = parseCommaSeparatedEmails(enquiry.contact_email);
    const storedSecondary = parseEnquirySecondaryEmails(enquiry.contact_emails);
    const primaryEmail = legacyEmails[0] || (enquiry.contact_email || '').trim();
    const secondaryParts = [
      ...storedSecondary,
      ...legacyEmails.slice(1),
    ].filter((email, idx, arr) => email && arr.findIndex((e) => e.toLowerCase() === email.toLowerCase()) === idx);
    const secondaryEmails = secondaryParts
      .filter((email) => email.toLowerCase() !== (primaryEmail || '').toLowerCase())
      .join(', ');

    setFormData({
      enquiry_date: enquiry.enquiry_date || new Date().toISOString().split('T')[0],
      source: enquiry.source || 'Email',
      client_id: enquiry.client_id || '',
      contact_person: enquiry.contact_person || '',
      contact_number: enquiry.contact_number || '',
      contact_email: primaryEmail,
      secondary_emails: secondaryEmails,
      site_location: enquiry.site_location || '',
      description: enquiry.description || '',
      estimated_value: enquiry.estimated_value || '',
      expected_closing_date: enquiry.expected_closing_date || '',
      status: enquiry.status || 'New',
      assigned_to_ids: ids,
      assigned_to_custom_names: names,
      cost_sheet_type: normalizeWorkingCostSheetType(enquiry.cost_sheet_type) || '',
    });
    setShowAddNameInput(false);
    setNewCustomName('');
    setUploadedFiles([]);

    const enquiryId = enquiry?.id;
    let docsList = [];
    if (enquiryId) {
      const { data: docs, error: docError } = await supabase
        .from(ENQUIRY_DOCUMENTS_TABLE)
        .select('id, file_name, file_path, file_type, file_size')
        .eq('enquiry_id', enquiryId);
      if (docError) {
        console.error('Error fetching enquiry documents for Edit:', docError);
      } else {
        docsList = Array.isArray(docs) ? docs : [];
      }
      const withUrls = await Promise.all(
        docsList.map(async (doc) => {
          const path = doc.file_path;
          if (!path) return { ...doc, fileUrl: null };
          try {
            const { data: signed } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUrl(path, 3600);
            if (signed?.signedUrl) return { ...doc, fileUrl: signed.signedUrl };
          } catch (_) {}
          const { data: publicData } = supabase.storage.from(DOCUMENTS_BUCKET).getPublicUrl(path);
          return { ...doc, fileUrl: publicData?.publicUrl || null };
        })
      );
      setExistingDocuments(withUrls);
    } else {
      setExistingDocuments([]);
    }

    setShowForm(true);
  };

  const handleView = async (enquiry) => {
    setViewingBrokenImageIds(new Set());
    setDocumentsLoadError(null);
    const enquiryId = enquiry?.id;
    let docsList = [];
    if (enquiryId) {
      const { data: documents, error: docError } = await supabase
        .from(ENQUIRY_DOCUMENTS_TABLE)
        .select('id, file_name, file_path, file_type, file_size')
        .eq('enquiry_id', enquiryId);

      if (docError) {
        console.error('Error fetching enquiry documents for View:', docError);
        setDocumentsLoadError(docError.message || 'Could not load documents.');
      } else {
        docsList = Array.isArray(documents) ? documents : [];
      }
    }

    const docsWithUrls = await Promise.all(
      docsList.map(async (doc) => {
        const path = doc.file_path;
        if (!path) return { ...doc, fileUrl: null };
        try {
          const { data: signed } = await supabase.storage
            .from(DOCUMENTS_BUCKET)
            .createSignedUrl(path, 3600);
          if (signed?.signedUrl) return { ...doc, fileUrl: signed.signedUrl };
        } catch (_) {}
        const { data: publicData } = supabase.storage
          .from(DOCUMENTS_BUCKET)
          .getPublicUrl(path);
        return { ...doc, fileUrl: publicData?.publicUrl || null };
      })
    );

    setViewingEnquiry({ ...enquiry, documents: docsWithUrls });
    setShowViewModal(true);
  };

  const handleDelete = async (id) => {
    if (!(await confirmDialog({ title: "Delete enquiry", message: 'Are you sure you want to delete this enquiry?', confirmLabel: "Delete", tone: "danger" }))) return;

    try {
      const { error } = await supabase
        .from('marketing_enquiries')
        .delete()
        .eq('id', id);

      if (error) throw error;
      fetchEnquiries();
    } catch (error) {
      console.error('Error deleting enquiry:', error);
      toast.error("Error deleting enquiry", error.message);
    }
  };

  const handleConvertToQuotation = async (enquiry) => {
    try {
      // Check if enquiry is already converted
      if (enquiry.is_converted_to_quotation) {
        toast.warning("Validation", "This enquiry has already been converted to a quotation.");
        return;
      }

      // Navigate to quotation tracker - enquiry will be marked as converted only after successful quotation creation
      navigate(`/app/marketing/quotation-tracker?enquiry_id=${enquiry.id}`);
    } catch (error) {
      console.error('Error converting enquiry:', error);
      toast.error("Error converting enquiry", error.message);
    }
  };

  const handleExport = () => {
    const exportData = enquiries.map(enquiry => {
      const customNames = Array.isArray(enquiry.assigned_to_custom_names) ? enquiry.assigned_to_custom_names : (enquiry.assigned_to_name?.trim() ? [enquiry.assigned_to_name] : []);
      const ids = Array.isArray(enquiry.assigned_to_ids) ? enquiry.assigned_to_ids : (enquiry.assigned_to ? [enquiry.assigned_to] : []);
      const userLabels = ids.map((id) => {
        const u = users.find((x) => x.id === id);
        return u ? (u.username?.trim() ? `${u.username} (${u.email})` : u.email) : id;
      });
      const assignedTo = [...customNames, ...userLabels].join('; ') || '-';
      const emailParts = parseCommaSeparatedEmails(enquiry.contact_email);
      const primaryEmailDisplay = emailParts[0] || (enquiry.contact_email || '').trim() || '-';
      const secondaryEmailDisplay = [
        ...parseEnquirySecondaryEmails(enquiry.contact_emails),
        ...emailParts.slice(1),
      ]
        .filter((email, idx, arr) => email && arr.findIndex((e) => e.toLowerCase() === email.toLowerCase()) === idx)
        .filter((email) => email.toLowerCase() !== primaryEmailDisplay.toLowerCase())
        .join(', ') || '-';
      return {
        'Enquiry Number': enquiry.enquiry_number,
        'Enquiry Date': enquiry.enquiry_date,
        'Source': enquiry.source,
        'Client': enquiry.marketing_clients?.client_name || '-',
        'Contact Person': enquiry.contact_person || '-',
        'Contact Number': enquiry.contact_number || '-',
        'Contact Email (Primary)': primaryEmailDisplay,
        'Secondary Emails': secondaryEmailDisplay,
        'Site Location': enquiry.site_location || '-',
        'Assigned To': assignedTo,
        'Estimated Value (₹)': enquiry.estimated_value || '-',
        'Expected Closing Date': enquiry.expected_closing_date || '-',
        'Enquiry Of': enquiry.description || '-',
        'Status': enquiry.is_converted_to_quotation ? 'Converted to quotation' : 'Open',
        'Enquiry Status': enquiry.enquiryLifecycleStatus || displayEnquiryLifecycleStatus(enquiry),
        'Converted to Quotation': enquiry.is_converted_to_quotation ? 'Yes' : 'No',
        'Created At': formatDateDdMmYyyy(enquiry.created_at),
      };
    });
    exportToExcel(exportData, 'Enquiries_Export', 'Enquiries');
  };

  return (
    <div className="w-full h-screen overflow-y-auto p-2 sm:p-3 md:p-4 lg:p-6">
      <div className="bg-white shadow p-3 sm:p-4 md:p-6 rounded-lg mb-4 md:mb-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4 md:mb-6">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Enquiry Master</h1>
            <p className="text-sm sm:text-base text-gray-600 mt-1">Manage all customer enquiries</p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 w-full sm:w-auto">
            {/* Search Bar */}
            <div className="relative flex-1 sm:flex-initial sm:w-64">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
              <input
                type="text"
                placeholder="Search by enquiry number, client name, or contact person..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm sm:text-base"
              />
            </div>
            {/* Date Range Filter */}
            <div className="relative">
              <button
                onClick={() => setShowCalendar(!showCalendar)}
                className={`flex items-center space-x-2 px-3 sm:px-4 py-2 border rounded-lg text-sm sm:text-base transition-colors ${
                  dateRange.startDate || dateRange.endDate
                    ? 'border-purple-500 bg-purple-50 text-purple-700'
                    : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                <Calendar className="w-4 h-4" />
                <span className="hidden sm:inline">
                  {dateRange.startDate && dateRange.endDate
                    ? `${formatDateDdMmYyyy(dateRange.startDate)} - ${formatDateDdMmYyyy(dateRange.endDate)}`
                    : dateRange.startDate
                    ? `From ${formatDateDdMmYyyy(dateRange.startDate)}`
                    : 'Select Date Range'}
                </span>
                <span className="sm:hidden">Date Range</span>
              </button>
              
              {showCalendar && (
                <>
                  <div 
                    className="fixed inset-0 z-40" 
                    onClick={() => setShowCalendar(false)}
                  ></div>
                  <div className="absolute right-0 mt-2 z-50">
                    <DateRangeCalendar
                      startDate={dateRange.startDate}
                      endDate={dateRange.endDate}
                      onDateRangeChange={(range) => {
                        setDateRange(range);
                        if (range.startDate && range.endDate) {
                          setShowCalendar(false);
                        }
                      }}
                    />
                  </div>
                </>
              )}
            </div>
            <button
              onClick={handleExport}
              className="flex items-center justify-center space-x-2 px-3 sm:px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors text-sm sm:text-base"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Export Excel</span>
              <span className="sm:hidden">Export</span>
            </button>
            <button
              onClick={async () => {
                setEditingEnquiry(null);
                const { data: { user } } = await supabase.auth.getUser();
                const defaultIds = user?.id ? [user.id] : [];
                setFormData({
                  enquiry_date: new Date().toISOString().split('T')[0],
                  source: 'Email',
                  client_id: '',
                  contact_person: '',
                  contact_number: '',
                  contact_email: '',
                  secondary_emails: '',
                  site_location: '',
                  description: '',
                  estimated_value: '',
                  expected_closing_date: '',
                  status: 'New',
                  assigned_to_ids: defaultIds,
                  assigned_to_custom_names: [],
                  cost_sheet_type: '',
                });
                setShowAddNameInput(false);
                setNewCustomName('');
                setUploadedFiles([]);
                setExistingDocuments([]);
                fetchClients();
                fetchUsers();
                fetchAssignedCustomNames();
                setShowForm(true);
              }}
              className="flex items-center justify-center space-x-2 px-3 sm:px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors text-sm sm:text-base"
            >
              <Plus className="w-4 h-4" />
              <span>New Enquiry</span>
            </button>
          </div>
        </div>

        <WorkingCostSheetFilter
          value={costSheetFilter}
          onChange={(next) => {
            setCostSheetFilter(next);
            setCurrentPage(1);
          }}
          domesticCount={enquiries.filter((enquiry) => enquiry.cost_sheet_type === 'domestic').length}
          internationalCount={enquiries.filter((enquiry) => enquiry.cost_sheet_type === 'international').length}
        />

        {/* Enquiries Table */}
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden" style={{ overflow: 'visible' }}>
          {loading ? (
            <div className="p-4 text-center text-gray-500">
              <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-purple-600"></div>
              <p className="mt-2 text-sm">Loading...</p>
            </div>
          ) : enquiries.length === 0 ? (
            <div className="p-6 text-center text-gray-500">
              <FileText className="w-10 h-10 mx-auto text-gray-400 mb-2" />
              <p className="text-base font-medium">No enquiries found</p>
              <p className="text-xs mt-1">Create your first enquiry to get started</p>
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
              <table className="w-full min-w-[1100px] text-xs">
                <thead className="bg-gray-100 border-b border-gray-200">
                  <tr>
                    <th className={MK_TH_SR}>Sr.No.</th>
                    <SortableTh label="Enquiry ID" column="number" sort={tableSort} onSort={setTableSort} className={MK_TH} />
                    <SortableTh label="Client Name" column="client" sort={tableSort} onSort={setTableSort} className={MK_TH} />
                    <SortableTh label="Date" column="date" sort={tableSort} onSort={setTableSort} className={MK_TH} />
                    <SortableTh label="Expected Closing Date" column="closing" sort={tableSort} onSort={setTableSort} className={MK_TH} />
                    <SortableTh label="Estimated Value" column="value" sort={tableSort} onSort={setTableSort} className={MK_TH} />
                    <SortableTh label="Enquiry Of" column="enquiryOf" sort={tableSort} onSort={setTableSort} className={MK_TH} />
                    <SortableTh label="Status" column="status" sort={tableSort} onSort={setTableSort} align="center" className={`${MK_TH} text-center`} />
                    <SortableTh label="Enquiry Status" column="po" sort={tableSort} onSort={setTableSort} align="center" className={`${MK_TH} text-center whitespace-nowrap`} />
                    <th className={MK_TH_ACTIONS}>Actions</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-100">
                  {(() => {
                    // Filter enquiries based on search query
                    const filteredEnquiries = enquiries.filter(enquiry => {
                      if (costSheetFilter && enquiry.cost_sheet_type !== costSheetFilter) return false;
                      if (!searchQuery) return true;
                      const query = searchQuery.toLowerCase();
                      const enquiryNumber = enquiry.enquiry_number?.toLowerCase() || '';
                      const clientName = enquiry.marketing_clients?.client_name?.toLowerCase() || '';
                      const contactPerson = enquiry.contact_person?.toLowerCase() || '';
                      const enquiryOf = String(enquiry.description || '').toLowerCase();
                      const lifecycle = String(enquiry.enquiryLifecycleStatus || displayEnquiryLifecycleStatus(enquiry)).toLowerCase();
                      return enquiryNumber.includes(query) || 
                             clientName.includes(query) || 
                             contactPerson.includes(query) ||
                             enquiryOf.includes(query) ||
                             lifecycle.includes(query);
                    });
                    
                    const sortedEnquiries = sortRows(filteredEnquiries, tableSort, (row, key) => {
                      if (key === "number") return row.enquiry_number || "";
                      if (key === "client") return row.marketing_clients?.client_name || "";
                      if (key === "date") return row.enquiry_date || "";
                      if (key === "closing") return row.expected_closing_date || "";
                      if (key === "value") return Number(row.estimated_value) || 0;
                      if (key === "enquiryOf") return row.description || "";
                      if (key === "status") return row.is_converted_to_quotation ? "Converted to quotation" : "Open";
                      if (key === "po") return row.enquiryLifecycleStatus || displayEnquiryLifecycleStatus(row);
                      return "";
                    });
                    const startIndex = (currentPage - 1) * itemsPerPage;
                    const endIndex = startIndex + itemsPerPage;
                    const paginatedEnquiries = sortedEnquiries.length > 20 
                      ? sortedEnquiries.slice(startIndex, endIndex)
                      : sortedEnquiries;
                    
                    return paginatedEnquiries.map((enquiry, index) => {
                      const isLastRow = index === paginatedEnquiries.length - 1;
                      return (
                    <tr key={enquiry.id} className="hover:bg-purple-50/30 transition-colors" data-is-last-row={isLastRow}>
                      <td className="px-3 py-2 text-center tabular-nums text-gray-600">{startIndex + index + 1}</td>
                      <td className="px-3 py-2">
                        <span className="text-xs font-semibold text-gray-900">{enquiry.enquiry_number}</span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="text-xs text-gray-700 font-medium">
                          {enquiry.marketing_clients?.client_name || '-'}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="text-xs text-gray-600">
                          {formatDateDdMmYyyy(enquiry.enquiry_date)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="text-xs text-gray-600">
                          {enquiry.expected_closing_date 
                            ? formatDateDdMmYyyy(enquiry.expected_closing_date)
                            : '-'}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="text-xs font-semibold text-gray-900">
                          {enquiry.estimated_value ? `₹${parseFloat(enquiry.estimated_value).toLocaleString('en-IN')}` : '-'}
                        </span>
                      </td>
                      <td className="px-3 py-2 max-w-[16rem]">
                        <span
                          className="block text-xs text-gray-700 truncate"
                          title={enquiry.description || ''}
                        >
                          {enquiry.description || <span className="text-gray-400">-</span>}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-center">
                        {enquiry.is_converted_to_quotation ? (
                          <span
                            className="inline-flex items-center px-2.5 py-1 text-[10px] font-semibold rounded-full bg-green-100 text-green-800 border border-green-200 whitespace-nowrap"
                            title="Already converted to quotation"
                          >
                            Converted to quotation
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleConvertToQuotation(enquiry)}
                            className="px-3 py-1 text-[10px] font-semibold rounded-md bg-purple-600 text-white hover:bg-purple-700 hover:shadow-sm active:scale-95 transition-all whitespace-nowrap"
                            title="Convert to quotation"
                          >
                            Convert to quotation
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center whitespace-nowrap">
                        {(() => {
                          const label = enquiry.enquiryLifecycleStatus || displayEnquiryLifecycleStatus(enquiry);
                          return (
                            <span
                              className={`inline-flex px-2.5 py-1 text-[10px] font-semibold rounded-full border ${enquiryLifecycleBadgeClass(label)}`}
                              title={
                                label === 'Closed'
                                  ? 'A purchase order has been generated for this enquiry'
                                  : label === 'Lost'
                                    ? 'Linked quotation was rejected'
                                    : label === 'Postpone'
                                      ? 'Linked quotation was cancelled'
                                      : 'Enquiry is open'
                              }
                            >
                              {label}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2 text-center" style={{ position: 'relative', overflow: 'visible' }}>
                        <div className="relative inline-block text-center" style={{ zIndex: menuOpen === enquiry.id ? 1000 : 'auto' }}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuOpen(menuOpen === enquiry.id ? null : enquiry.id);
                            }}
                            className="p-1.5 hover:bg-purple-100 rounded-md transition-colors text-gray-600 hover:text-purple-700"
                            title="Actions"
                            data-enquiry-id={enquiry.id}
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
                          {menuOpen === enquiry.id && (
                            <>
                              <div 
                                className="fixed inset-0 z-40" 
                                onClick={() => setMenuOpen(null)}
                                style={{ backgroundColor: 'transparent' }}
                              ></div>
                              <div 
                                ref={(el) => {
                                  if (el && menuOpen === enquiry.id) {
                                    setTimeout(() => {
                                      const button = el.previousElementSibling;
                                      const row = el.closest('tr');
                                      const isLastRow = row?.getAttribute('data-is-last-row') === 'true';
                                      
                                      if (button) {
                                        const rect = button.getBoundingClientRect();
                                        const viewportHeight = window.innerHeight;
                                        const dropdownHeight = el.offsetHeight || 150;
                                        const spaceBelow = viewportHeight - rect.bottom;
                                        const spaceAbove = rect.top;
                                        
                                        // Reset all positioning classes
                                        el.classList.remove('mt-1', 'mb-1', 'bottom-full', 'top-full');
                                        
                                        // Check if it's the last row or if there's not enough space below
                                        const needsTopPosition = isLastRow || (spaceBelow < dropdownHeight && spaceAbove > dropdownHeight);
                                        
                                        if (needsTopPosition) {
                                          el.classList.add('mb-1', 'bottom-full');
                                        } else {
                                          el.classList.add('mt-1', 'top-full');
                                        }
                                      }
                                    }, 0);
                                  }
                                }}
                                className="absolute right-0 top-full mt-1 bg-white rounded-md shadow-lg border border-gray-200"
                                style={{ 
                                  minWidth: '140px',
                                  width: 'auto',
                                  zIndex: 1000,
                                  overflow: 'hidden',
                                  maxHeight: 'none'
                                }}
                              >
                                <div className="py-0.5" style={{ overflow: 'visible' }}>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleView(enquiry);
                                      setMenuOpen(null);
                                    }}
                                    className="flex items-center space-x-2 w-full px-3 py-1.5 text-xs text-gray-700 hover:bg-purple-50 text-left transition-colors whitespace-nowrap"
                                  >
                                    <Eye className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span className="flex-1">View</span>
                                  </button>
                                  {!enquiry.is_converted_to_quotation && (
                                    <>
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleEdit(enquiry);
                                          setMenuOpen(null);
                                        }}
                                        className="flex items-center space-x-2 w-full px-3 py-1.5 text-xs text-gray-700 hover:bg-purple-50 text-left transition-colors whitespace-nowrap"
                                      >
                                        <Edit2 className="w-3.5 h-3.5 flex-shrink-0" />
                                        <span className="flex-1">Edit</span>
                                      </button>
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleDelete(enquiry.id);
                                          setMenuOpen(null);
                                        }}
                                        className="flex items-center space-x-2 w-full px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 text-left transition-colors whitespace-nowrap"
                                      >
                                        <Trash2 className="w-3.5 h-3.5 flex-shrink-0" />
                                        <span className="flex-1">Delete</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Pagination */}
        {enquiries.length > 20 && (
          <div className="mt-2 flex flex-col sm:flex-row items-center justify-between gap-3 px-3 sm:px-4 py-2 bg-white border-t border-gray-200 rounded-b-lg">
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-600">
                Showing {((currentPage - 1) * itemsPerPage) + 1} to {Math.min(currentPage * itemsPerPage, enquiries.length)} of {enquiries.length}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-gray-600">Show:</span>
                <select
                  value={itemsPerPage}
                  onChange={(e) => {
                    setItemsPerPage(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="px-2 py-1 text-xs border border-gray-300 rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={30}>30</option>
                </select>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                disabled={currentPage === 1}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  currentPage === 1
                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                    : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                }`}
              >
                Previous
              </button>
              <span className="text-xs text-gray-600 px-2">
                Page {currentPage} of {Math.ceil(enquiries.length / itemsPerPage)}
              </span>
              <button
                onClick={() => setCurrentPage(prev => Math.min(Math.ceil(enquiries.length / itemsPerPage), prev + 1))}
                disabled={currentPage >= Math.ceil(enquiries.length / itemsPerPage)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  currentPage >= Math.ceil(enquiries.length / itemsPerPage)
                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                    : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                }`}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Create/Edit Enquiry Modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-5xl w-full max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="p-4 sm:p-6 border-b border-gray-200 flex justify-between items-center">
              <div>
                <h2 className="text-lg sm:text-xl font-semibold text-gray-900">
                  {editingEnquiry ? 'Edit Enquiry' : 'Create New Enquiry'}
                </h2>
                <p className="text-xs sm:text-sm text-gray-600 mt-1">Add a new customer enquiry to the system</p>
              </div>
              <button
                onClick={() => {
                  setShowForm(false);
                  setEditingEnquiry(null);
                  setUploadedFiles([]);
                  setExistingDocuments([]);
                }}
                className="p-2 hover:bg-gray-100 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-4 sm:p-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                <div className="min-w-0">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Enquiry Date <span className="text-red-500">*</span>
                  </label>
                  <FormDateInput value={formData.enquiry_date} onChange={(e) => handleDateInputChange('enquiry_date', e)}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    required
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Source <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={formData.source}
                    onChange={(e) => setFormData({ ...formData, source: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    required
                  >
                    <option value="Email">Email</option>
                    <option value="Phone">Phone</option>
                    <option value="Website">Website</option>
                    <option value="Referral">Referral</option>
                    <option value="Expo">Expo</option>
                    <option value="Tender">Tender</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Working Cost Sheet <span className="text-red-500">*</span>
                  </label>
                  <div className="flex flex-col sm:flex-row gap-3">
                    {WORKING_COST_SHEET_OPTIONS.map((option) => {
                      const selected = formData.cost_sheet_type === option.id;
                      return (
                        <label
                          key={option.id}
                          className={`flex items-center gap-2 px-4 py-2.5 border rounded-lg cursor-pointer transition-colors ${
                            selected
                              ? 'border-purple-600 bg-purple-50 text-purple-900'
                              : 'border-gray-300 bg-white text-gray-800 hover:border-purple-300'
                          }`}
                        >
                          <input
                            type="radio"
                            name="cost_sheet_type"
                            value={option.id}
                            checked={selected}
                            onChange={() => setFormData({ ...formData, cost_sheet_type: option.id })}
                            className="text-purple-600 focus:ring-purple-500"
                            required
                          />
                          <span className="text-sm font-medium">{option.label}</span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">One sheet is used for this enquiry. The quotation cost sheet opens on this choice.</p>
                </div>

                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Client <span className="text-red-500">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => navigate('/app/marketing/client-master')}
                      className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-purple-600 text-white rounded-md hover:bg-purple-700"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>New Client</span>
                    </button>
                  </div>
                  <select
                    value={formData.client_id}
                    onChange={(e) => handleClientChange(e.target.value)}
                    className="w-full min-w-0 px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    required
                  >
                    <option value="">Select a client</option>
                    {clients.map((client) => (
                      <option key={client.id} value={client.id}>
                        {client.client_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Contact Person</label>
                  <input
                    type="text"
                    value={formData.contact_person}
                    onChange={(e) => setFormData({ ...formData, contact_person: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Contact Number</label>
                  <input
                    type="text"
                    value={formData.contact_number}
                    onChange={(e) => setFormData({ ...formData, contact_number: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Primary Email</label>
                  <input
                    type="text"
                    value={formData.contact_email}
                    onChange={(e) => setFormData({ ...formData, contact_email: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    placeholder="Primary email (shown on quotations)"
                  />
                  <p className="text-xs text-gray-500 mt-1">Comma-separated: first is primary, rest are secondary.</p>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Secondary Emails</label>
                  <input
                    type="text"
                    value={formData.secondary_emails}
                    onChange={(e) => setFormData({ ...formData, secondary_emails: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    placeholder="Comma-separated emails (internal reference only)"
                  />
                  <p className="text-xs text-gray-500 mt-1">Secondary emails are stored for internal use and will not appear on quotations.</p>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Site Location</label>
                  <input
                    type="text"
                    value={formData.site_location}
                    onChange={(e) => setFormData({ ...formData, site_location: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Enquiry Of</label>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    aria-label="Enquiry Of"
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    rows={4}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Estimated Value (₹)</label>
                  <NumberInput
                    value={formData.estimated_value}
                    onChange={(e) => setFormData({ ...formData, estimated_value: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    placeholder="e.g., 5,00,000"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Expected Closing Date</label>
                  <FormDateInput value={formData.expected_closing_date} onChange={(e) => handleDateInputChange('expected_closing_date', e)}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Status</label>
                  <select
                    value={formData.status}
                    onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  >
                    <option value="New">New</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Follow Up">Follow Up</option>
                    <option value="Closed">Closed</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Assigned To</label>
                  <div className="flex items-center gap-1.5 min-h-[2.5rem] px-3 py-1.5 border border-gray-300 rounded-lg focus-within:ring-2 focus-within:ring-purple-500 focus-within:border-transparent bg-white">
                    <button
                      type="button"
                      onClick={() => setShowAddNameInput(!showAddNameInput)}
                      className="flex-shrink-0 p-1 rounded text-gray-500 hover:bg-purple-100 hover:text-purple-600 transition-colors"
                      title="Add name"
                    >
                      <UserPlus className="w-4 h-4" />
                    </button>
                    <div className="flex-1 flex flex-wrap items-center gap-1 min-h-[1.5rem] py-0.5">
                      {formData.assigned_to_ids?.map((id) => {
                        const u = users.find((x) => x.id === id);
                        const label = u ? (u.username?.trim() || u.email || id) : id;
                        return (
                          <span
                            key={`user-${id}`}
                            className="inline-flex items-center gap-0.5 pl-1.5 pr-0.5 py-0.5 rounded text-xs bg-purple-100 text-purple-800 border border-purple-200"
                          >
                            <span className="max-w-[100px] truncate" title={u?.email}>{label}</span>
                            <button
                              type="button"
                              onClick={() => setFormData((prev) => ({
                                ...prev,
                                assigned_to_ids: (prev.assigned_to_ids || []).filter((x) => x !== id),
                              }))}
                              className="hover:bg-purple-200 rounded p-0.5"
                              aria-label="Remove"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        );
                      })}
                      {formData.assigned_to_custom_names?.map((name, idx) => (
                        <span
                          key={`custom-${idx}-${name}`}
                          className="inline-flex items-center gap-0.5 pl-1.5 pr-0.5 py-0.5 rounded text-xs bg-red-100 text-red-900 border border-red-200"
                        >
                          <span className="max-w-[80px] truncate">{name}</span>
                          <button
                            type="button"
                            onClick={() => setFormData((prev) => ({
                              ...prev,
                              assigned_to_custom_names: (prev.assigned_to_custom_names || []).filter((_, i) => i !== idx),
                            }))}
                            className="hover:bg-red-200 rounded p-0.5"
                            aria-label="Remove"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      {showAddNameInput ? (
                        <input
                          type="text"
                          value={newCustomName}
                          onChange={(e) => setNewCustomName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const name = newCustomName.trim();
                              if (name && !(formData.assigned_to_custom_names || []).includes(name)) {
                                setFormData((prev) => ({
                                  ...prev,
                                  assigned_to_custom_names: [...(prev.assigned_to_custom_names || []), name],
                                }));
                                setCustomNamesOptions((prev) => (prev.includes(name) ? prev : [...prev, name].sort()));
                                setNewCustomName('');
                                setShowAddNameInput(false);
                              }
                            } else if (e.key === 'Escape') {
                              setShowAddNameInput(false);
                              setNewCustomName('');
                            }
                          }}
                          onBlur={() => {
                            const name = newCustomName.trim();
                            if (name && !(formData.assigned_to_custom_names || []).includes(name)) {
                              setFormData((prev) => ({
                                ...prev,
                                assigned_to_custom_names: [...(prev.assigned_to_custom_names || []), name],
                              }));
                              setCustomNamesOptions((prev) => (prev.includes(name) ? prev : [...prev, name].sort()));
                            }
                            setNewCustomName('');
                            setShowAddNameInput(false);
                          }}
                          placeholder="Name, Enter"
                          className="w-20 min-w-[4rem] px-1.5 py-0.5 text-xs border-0 border-b border-gray-400 rounded-none bg-transparent focus:outline-none focus:ring-0 focus:border-purple-500"
                          autoFocus
                        />
                      ) : (
                        <select
                          value=""
                          onChange={(e) => {
                            const v = e.target.value;
                            e.target.value = '';
                            if (!v) return;
                            if (v.startsWith('user:')) {
                              const id = v.slice(5);
                              if (id && !(formData.assigned_to_ids || []).includes(id)) {
                                setFormData((prev) => ({
                                  ...prev,
                                  assigned_to_ids: [...(prev.assigned_to_ids || []), id],
                                }));
                              }
                            } else if (v.startsWith('name:')) {
                              const name = v.slice(5).trim();
                              if (name && !(formData.assigned_to_custom_names || []).includes(name)) {
                                setFormData((prev) => ({
                                  ...prev,
                                  assigned_to_custom_names: [...(prev.assigned_to_custom_names || []), name],
                                }));
                              }
                            }
                          }}
                          className="flex-1 min-w-0 max-w-[120px] py-0.5 pl-1 pr-6 text-xs border-0 bg-transparent text-gray-600 focus:ring-0 focus:outline-none cursor-pointer"
                        >
                          <option value="">Add user...</option>
                          {users
                            .filter((u) => !(formData.assigned_to_ids || []).includes(u.id))
                            .map((u) => (
                              <option key={u.id} value={`user:${u.id}`}>
                                {u.username?.trim() || u.email || u.id}
                              </option>
                            ))}
                          {customNamesOptions
                            .filter((n) => !(formData.assigned_to_custom_names || []).includes(n))
                            .map((n) => (
                              <option key={n} value={`name:${n}`}>{n}</option>
                            ))}
                        </select>
                      )}
                    </div>
                  </div>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Upload Documents & Images</label>
                  {existingDocuments.length > 0 && (
                    <div className="mb-3">
                      <p className="text-xs text-gray-600 mb-2">
                        Already attached ({existingDocuments.filter((d) => !documentsToRemove.includes(d.id)).length}
                        {documentsToRemove.length > 0 && `, ${documentsToRemove.length} marked for removal`})
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {existingDocuments.map((doc) => {
                          const markedForRemoval = documentsToRemove.includes(doc.id);
                          const isImage = doc.file_type && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(String(doc.file_type).toLowerCase());
                          return (
                            <div
                              key={doc.id}
                              className={`relative bg-white border rounded-lg overflow-hidden group ${markedForRemoval ? 'border-red-300 bg-red-50/50 opacity-75' : 'border-gray-200'}`}
                            >
                              {markedForRemoval && (
                                <div className="absolute inset-0 z-10 flex items-center justify-center bg-red-100/80 rounded-lg">
                                  <span className="text-xs font-semibold text-red-700 px-2 py-1 bg-white/90 rounded">Will be removed</span>
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  if (markedForRemoval) {
                                    setDocumentsToRemove((prev) => prev.filter((id) => id !== doc.id));
                                  } else {
                                    setDocumentsToRemove((prev) => [...prev, doc.id]);
                                  }
                                }}
                                className={`absolute top-1 right-1 z-20 p-1 rounded-full transition-opacity ${markedForRemoval ? 'bg-gray-500 hover:bg-gray-600' : 'bg-red-500 hover:bg-red-600'} text-white opacity-0 group-hover:opacity-100 focus:opacity-100`}
                                title={markedForRemoval ? 'Undo remove' : 'Remove document'}
                                aria-label={markedForRemoval ? 'Undo remove' : 'Remove document'}
                              >
                                {markedForRemoval ? (
                                  <RotateCcw className="w-3.5 h-3.5" title="Undo remove" />
                                ) : (
                                  <Trash2 className="w-3.5 h-3.5" />
                                )}
                              </button>
                              {isImage && doc.fileUrl ? (
                                <a href={doc.fileUrl} target="_blank" rel="noopener noreferrer" className="block aspect-square bg-gray-100">
                                  <img src={doc.fileUrl} alt={doc.file_name} className="w-full h-full object-cover" />
                                </a>
                              ) : (
                                <div className="aspect-square bg-gray-100 flex items-center justify-center">
                                  <FileText className="w-10 h-10 text-gray-400" />
                                </div>
                              )}
                              <div className="p-2 border-t border-gray-100">
                                <p className="text-xs font-medium text-gray-900 truncate" title={doc.file_name}>{doc.file_name}</p>
                                {doc.file_size != null && <p className="text-[10px] text-gray-500">{(Number(doc.file_size) / 1024).toFixed(1)} KB</p>}
                                {doc.fileUrl && !markedForRemoval && (
                                  <a href={doc.fileUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 mt-1 text-xs text-purple-600 hover:text-purple-700 font-medium">
                                    <Eye className="w-3.5 h-3.5" /> View
                                  </a>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <input
                    type="file"
                    multiple
                    accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                    onChange={(e) => {
                      const newFiles = e.target.files ? Array.from(e.target.files) : [];
                      setUploadedFiles((prev) => [...prev, ...newFiles]);
                      e.target.value = '';
                    }}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-sm file:bg-purple-50 file:text-purple-700 hover:file:bg-purple-100"
                  />
                  {uploadedFiles.length > 0 && (
                    <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                      {uploadedFiles.map((file, index) => {
                        const isImg = file.type.startsWith('image/');
                        const previewUrl = isImg ? URL.createObjectURL(file) : null;
                        return (
                          <div
                            key={`${file.name}-${index}`}
                            className="relative bg-white border border-gray-200 rounded-lg overflow-hidden group"
                          >
                            <button
                              type="button"
                              onClick={() => setUploadedFiles((prev) => prev.filter((_, i) => i !== index))}
                              className="absolute top-1 right-1 z-10 p-1 rounded-full bg-red-500 text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                              aria-label="Remove"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                            {isImg && previewUrl ? (
                              <div className="aspect-square bg-gray-100">
                                <img
                                  src={previewUrl}
                                  alt={file.name}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                            ) : (
                              <div className="aspect-square bg-gray-100 flex items-center justify-center">
                                <FileText className="w-10 h-10 text-gray-400" />
                              </div>
                            )}
                            <div className="p-2 border-t border-gray-100">
                              <p className="text-xs font-medium text-gray-900 truncate" title={file.name}>{file.name}</p>
                              <p className="text-[10px] text-gray-500">{file.size ? (file.size / 1024).toFixed(1) + ' KB' : ''}</p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end space-x-3 mt-6 pt-6 border-t border-gray-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowForm(false);
                    setEditingEnquiry(null);
                    setUploadedFiles([]);
                    setExistingDocuments([]);
                    setDocumentsToRemove([]);
                  }}
                  className="px-6 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`px-6 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors ${
                    submitting ? 'opacity-50 cursor-not-allowed' : ''
                  }`}
                >
                  {submitting ? 'Saving...' : (editingEnquiry ? 'Update Enquiry' : 'Create Enquiry')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Enquiry Modal */}
      {showViewModal && viewingEnquiry && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-5xl w-full max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="sticky top-0 bg-gradient-to-r from-red-600 to-red-800 text-white p-4 sm:p-6 flex justify-between items-center rounded-t-xl">
              <div>
                <h2 className="text-xl sm:text-2xl font-bold">Enquiry Details</h2>
                <p className="text-sm text-purple-100 mt-1">{viewingEnquiry.enquiry_number}</p>
              </div>
              <button
                onClick={() => {
                  setShowViewModal(false);
                  setViewingEnquiry(null);
                  setDocumentsLoadError(null);
                }}
                className="p-2 hover:bg-white/20 rounded-lg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content */}
            <div className="p-4 sm:p-6 space-y-6">
              {/* Basic Information Section */}
              <div className="bg-gray-50 rounded-lg p-4 sm:p-5">
                <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
                  <FileText className="w-5 h-5 text-purple-600" />
                  Basic Information
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Enquiry Number</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm font-semibold text-gray-900">
                        {viewingEnquiry.enquiry_number || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Enquiry Date</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.enquiry_date 
                          ? formatDateDdMmYyyy(viewingEnquiry.enquiry_date)
                          : <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Client Name</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.marketing_clients?.client_name || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Source</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.source || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Working Cost Sheet</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {workingCostSheetLabel(viewingEnquiry.cost_sheet_type) || <span className="text-gray-400 italic">Not selected</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Status</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      {viewingEnquiry.status || viewingEnquiry.is_converted_to_quotation ? (
                        <span className={`inline-flex px-2.5 py-1 text-xs font-semibold rounded-full ${
                          viewingEnquiry.is_converted_to_quotation 
                            ? 'bg-green-100 text-green-700 border border-green-200' 
                            : viewingEnquiry.status === 'New' 
                            ? 'bg-red-100 text-red-800 border border-red-200'
                            : viewingEnquiry.status === 'In Progress'
                            ? 'bg-yellow-100 text-yellow-700 border border-yellow-200'
                            : viewingEnquiry.status === 'Follow Up'
                            ? 'bg-orange-100 text-orange-700 border border-orange-200'
                            : 'bg-gray-100 text-gray-700 border border-gray-200'
                        }`}>
                          {viewingEnquiry.is_converted_to_quotation ? 'Converted to quotation' : viewingEnquiry.status}
                        </span>
                      ) : (
                        <span className="text-gray-400 italic text-sm">Not provided</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Expected Closing Date</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.expected_closing_date 
                          ? formatDateDdMmYyyy(viewingEnquiry.expected_closing_date)
                          : <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Estimated Value</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm font-semibold text-gray-900">
                        {viewingEnquiry.estimated_value 
                          ? `₹${parseFloat(viewingEnquiry.estimated_value).toLocaleString('en-IN')}` 
                          : <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Assigned To</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {(() => {
                          const customNames = Array.isArray(viewingEnquiry.assigned_to_custom_names)
                            ? viewingEnquiry.assigned_to_custom_names
                            : (viewingEnquiry.assigned_to_name?.trim() ? [viewingEnquiry.assigned_to_name.trim()] : []);
                          const ids = Array.isArray(viewingEnquiry.assigned_to_ids)
                            ? viewingEnquiry.assigned_to_ids
                            : (viewingEnquiry.assigned_to ? [viewingEnquiry.assigned_to] : []);
                          const userLabels = ids.map((id) => {
                            const u = users.find((x) => x.id === id);
                            return u ? (u.username?.trim() ? `${u.username} (${u.email})` : u.email) : id;
                          });
                          const all = [...customNames, ...userLabels];
                          return all.length > 0 ? all.join(', ') : <span className="text-gray-400 italic">Not provided</span>;
                        })()}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Contact Information Section */}
              <div className="bg-gray-50 rounded-lg p-4 sm:p-5">
                <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
                  <Users className="w-5 h-5 text-purple-600" />
                  Contact Information
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Contact Person</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.contact_person || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Contact Number</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.contact_number || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Primary Email</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {parseCommaSeparatedEmails(viewingEnquiry.contact_email)[0] || viewingEnquiry.contact_email || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Secondary Emails</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {(() => {
                          const parts = parseCommaSeparatedEmails(viewingEnquiry.contact_email);
                          const primary = (parts[0] || '').toLowerCase();
                          const secondary = [
                            ...parseEnquirySecondaryEmails(viewingEnquiry.contact_emails),
                            ...parts.slice(1),
                          ]
                            .filter((email, idx, arr) => email && arr.findIndex((e) => e.toLowerCase() === email.toLowerCase()) === idx)
                            .filter((email) => email.toLowerCase() !== primary)
                            .join(', ');
                          return secondary || <span className="text-gray-400 italic">Not provided</span>;
                        })()}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Location & Enquiry Of Section */}
              <div className="bg-gray-50 rounded-lg p-4 sm:p-5">
                <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
                  <MapPin className="w-5 h-5 text-purple-600" />
                  Location & Enquiry Of
                </h3>
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Site Location</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-gray-900">
                        {viewingEnquiry.site_location || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">Enquiry Of</label>
                    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5 min-h-[100px]">
                      <p className="text-sm text-gray-900 whitespace-pre-wrap">
                        {viewingEnquiry.description || <span className="text-gray-400 italic">Not provided</span>}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Documents Section */}
              <div className="bg-gray-50 rounded-lg p-4 sm:p-5">
                <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
                  <FileText className="w-5 h-5 text-purple-600" />
                  Documents & Images
                </h3>
                {documentsLoadError && (
                  <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
                    {documentsLoadError} Ensure table &quot;{ENQUIRY_DOCUMENTS_TABLE}&quot; exists — run <code className="text-xs bg-amber-100 px-1 rounded">marketing_enquiry_documents_schema.sql</code> in Supabase SQL Editor.
                  </div>
                )}
                {viewingEnquiry.documents && viewingEnquiry.documents.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {viewingEnquiry.documents.map((doc) => {
                      const fileUrl = doc.fileUrl || (doc.file_path
                        ? supabase.storage.from(DOCUMENTS_BUCKET).getPublicUrl(doc.file_path).data?.publicUrl
                        : null);
                      const isImage = doc.file_type && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(String(doc.file_type).toLowerCase());
                      const imageBroken = viewingBrokenImageIds.has(doc.id);
                      const showImage = isImage && fileUrl && !imageBroken;
                      return (
                        <div key={doc.id} className="bg-white border border-gray-200 rounded-lg overflow-hidden hover:border-purple-300 transition-colors shadow-sm">
                          {showImage ? (
                            <a
                              href={fileUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block aspect-square bg-gray-100"
                            >
                              <img
                                src={fileUrl}
                                alt={doc.file_name || 'Document'}
                                className="w-full h-full object-cover"
                                onError={() => setViewingBrokenImageIds((prev) => new Set([...prev, doc.id]))}
                              />
                            </a>
                          ) : (
                            <div className="aspect-square bg-gray-100 flex items-center justify-center">
                              <FileText className="w-12 h-12 text-gray-400" />
                            </div>
                          )}
                          <div className="p-2 border-t border-gray-100">
                            <p className="text-xs font-medium text-gray-900 truncate" title={doc.file_name}>{doc.file_name || 'Document'}</p>
                            {doc.file_size != null && (
                              <p className="text-[10px] text-gray-500">{(Number(doc.file_size) / 1024).toFixed(1)} KB</p>
                            )}
                            {fileUrl && (
                              <a
                                href={fileUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 mt-1 text-xs text-purple-600 hover:text-purple-700 font-medium"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="bg-white border border-gray-200 rounded-lg px-3 py-4 text-center">
                    <FileText className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                    <p className="text-sm text-gray-400 italic">No documents attached</p>
                    {!documentsLoadError && (
                      <p className="text-xs text-gray-500 mt-1">Uploads appear here after save. If you just added files, ensure table &quot;{ENQUIRY_DOCUMENTS_TABLE}&quot; exists and storage bucket &quot;{DOCUMENTS_BUCKET}&quot; is created.</p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="sticky bottom-0 bg-white border-t border-gray-200 p-4 sm:p-6 flex justify-end gap-3 rounded-b-xl">
              <button
                onClick={() => {
                  setShowViewModal(false);
                  setViewingEnquiry(null);
                  setDocumentsLoadError(null);
                }}
                className="px-6 py-2.5 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EnquiryMaster;

