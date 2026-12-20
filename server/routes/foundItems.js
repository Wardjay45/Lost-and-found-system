import { createEditReportHandler } from '../services/editReport.js';
import { prepareReport } from '../services/embeddingJobs.js';
import { cancelItemReport } from '../services/reportStatus.js';
import { backgroundTask } from '../services/backgroundTask.js';
import { Router } from 'express';
import multer from 'multer';
import supabase from '../db.js';
import { readAll } from '../services/readAll.js';
import { requireReportLocation, parseLocationDetails } from '../services/reportLocations.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

// Upload buffer to Supabase Storage, return public URL
const uploadBuffer = async (bucket, buffer, mimeType) => {
  try {
    const ext = mimeType.split('/')[1] || 'jpeg';
    const filename = `found-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.${ext}`;
    const { error } = await supabase.storage
      .from(bucket)
      .upload(filename, buffer, { contentType: mimeType, upsert: false });
    if (error) { console.error('Supabase upload error:', error.message); return null; }
    const { data: { publicUrl } } = supabase.storage.from(bucket).getPublicUrl(filename);
    return publicUrl;
  } catch (err) {
    console.error('Upload error:', err.message);
    return null;
  }
};

// Convert base64 to buffer and upload to Supabase Storage
const uploadBase64 = async (base64Data) => {
  if (!base64Data) return null;
  try {
    const matches = base64Data.match(/^data:(image\/\w+);base64,(.+)$/);
    if (!matches) return base64Data;
    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const url = await uploadBuffer('lost-items', buffer, mimeType);
    return url || base64Data;
  } catch (err) {
    console.error('Base64 upload error:', err.message);
    return base64Data;
  }
};

// GET /api/found-items
router.get('/', async (req, res) => {
  try {
    const { search, status, category, sort, view } = req.query;
    const columns = view === 'admin' ? 'id,item_id,description,category_id,category_name,category_icon,location_details,last_updated,status,image,image_color,image_icon,resolved_date,cancel_reason,cancellation_actor,location_found,current_location,date_found,finder_id,finder_name,condition' : '*';
    let query = supabase.from('found_items').select(columns);
    if (status && status !== 'all') query = query.eq('status', status);
    if (category && category !== 'all') query = query.eq('category_name', category);
    const sortField = sort === 'status' ? 'status' : 'date_found';
    query = query.order(sortField, { ascending: false }).order('id', { ascending: false });
    const data = await readAll(query);
    let filtered = data;
    if (search) {
      const q = search.toLowerCase();
      filtered = data.filter(item =>
        item.description.toLowerCase().includes(q) ||
        (item.item_id && item.item_id.toLowerCase().includes(q)) ||
        (item.finder_name && item.finder_name.toLowerCase().includes(q)) ||
        (item.location_found && item.location_found.toLowerCase().includes(q))
      );
    }
    res.json(filtered);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/found-items/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('found_items')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Found item not found' });
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /api/found-items/upload (multipart file upload)
router.post('/upload', upload.single('image'), async (req, res) => {
  try {
    const { description, category_name, location_found, finder_name, finder_id, condition } = req.body;
    if (!description || !location_found) {
      return res.status(400).json({ error: 'Description and location are required' });
    }
    const locationDetails = parseLocationDetails(req.body.location_details);
    const approvedLocation = await requireReportLocation(supabase, location_found);
    let imageUrl = null;
    if (req.file) {
      imageUrl = await uploadBuffer('lost-items', req.file.buffer, req.file.mimetype);
      if (!imageUrl) {
        imageUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
      }
    }
    const { count } = await supabase.from('found_items').select('*', { count: 'exact', head: true });
    const itemId = `FOUND-${String((count || 0) + 1).padStart(4, '0')}`;
    const { data, error } = await supabase
      .from('found_items')
      .insert({
        item_id: itemId, description,
        category_name: category_name || 'Miscellaneous',
        category_icon: '📦',
        location_found: approvedLocation,
        location_details: locationDetails,
        current_location: approvedLocation,
        finder_name, finder_id: finder_id || null,
        condition: condition || 'Good', image: imageUrl, status: 'pending',
      })
      .select().single();
    if (error) throw error;
    backgroundTask(prepareReport(supabase, 'found_items', data.id));

    res.status(201).json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /api/found-items (JSON body)
router.post('/', async (req, res) => {
  try {
    const { description, category_id, category_name, category_icon, location_found, finder_name, finder_id, condition, image } = req.body;
    if (!description || !location_found) {
      return res.status(400).json({ error: 'Description and location are required' });
    }
    const locationDetails = parseLocationDetails(req.body.location_details);
    const approvedLocation = await requireReportLocation(supabase, location_found);
    const imageUrl = await uploadBase64(image);
    const { count } = await supabase.from('found_items').select('*', { count: 'exact', head: true });
    const itemId = `FOUND-${String((count || 0) + 1).padStart(4, '0')}`;
    const { data, error } = await supabase
      .from('found_items')
      .insert({
        item_id: itemId, description,
        category_id, category_name: category_name || 'Miscellaneous',
        category_icon: category_icon || '📦',
        location_found: approvedLocation,
        location_details: locationDetails,
        current_location: approvedLocation,
        finder_name, finder_id,
        condition: condition || 'Good', image: imageUrl, status: 'pending',
      })
      .select().single();
    if (error) throw error;
    backgroundTask(prepareReport(supabase, 'found_items', data.id));

    res.status(201).json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT /api/found-items/:id/status
router.put('/:id/status', async (req, res) => {
  try {
    const { status, cancel_reason } = req.body;
    if (status === 'cancelled') {
      const report = await cancelItemReport(supabase, {
        table: 'found_items', id: req.params.id, actorId: req.actor.id, reason: cancel_reason, ownerOnly: false,
      });
      res.locals.activityRecorded = true;
      return res.json(report);
    }
    if (status !== 'active') return res.status(400).json({ error: 'Choose a valid report action.' });
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid report ID.' });
    const { data, error } = await supabase.rpc('confirm_found_handover', { report_id: id, admin_id: req.actor.id });
    if (error) return res.status(error.code === '42501' ? 403 : 503).json({ error: 'Unable to confirm handover. Refresh and try again.' });
    if (!data) return res.status(409).json({ error: 'This report is no longer pending. Refresh and check its status.' });
    res.locals.activityRecorded = true;
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT /api/found-items/:id
router.put('/:id', createEditReportHandler({ client: supabase, kind: 'found', uploadImage: uploadBase64, onChange: id => backgroundTask(prepareReport(supabase, 'found_items', id)) }));

// DELETE /api/found-items/:id
router.delete('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('found_items')
      .delete()
      .eq('id', req.params.id).select('id').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Report not found or already deleted.' });
    res.json({ message: 'Found item deleted successfully' });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

export default router;
