import { createEditReportHandler } from '../services/editReport.js';
import { prepareReport } from '../services/embeddingJobs.js';
import { cancelItemReport, validateStatusChange } from '../services/reportStatus.js';
import { backgroundTask } from '../services/backgroundTask.js';
import { Router } from 'express';
import multer from 'multer';
import supabase from '../db.js';
import { readAll } from '../services/readAll.js';
import { requireReportLocation, parseLocationDetails } from '../services/reportLocations.js';
import { createRecoveryClaimHandler } from './recoveryFeedback.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

// Upload buffer to Supabase Storage, return public URL
const uploadBuffer = async (buffer, mimeType) => {
  try {
    const ext = mimeType.split('/')[1] || 'jpeg';
    const filename = `lost-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.${ext}`;
    const { error } = await supabase.storage
      .from('lost-items')
      .upload(filename, buffer, { contentType: mimeType, upsert: false });
    if (error) { console.error('Supabase upload error:', error.message); return null; }
    const { data: { publicUrl } } = supabase.storage.from('lost-items').getPublicUrl(filename);
    return publicUrl;
  } catch (err) {
    console.error('Upload error:', err.message);
    return null;
  }
};

// Convert base64 to buffer and upload
const uploadBase64 = async (base64Data) => {
  if (!base64Data) return null;
  try {
    const matches = base64Data.match(/^data:(image\/\w+);base64,(.+)$/);
    if (!matches) return base64Data;
    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const url = await uploadBuffer(buffer, mimeType);
    return url || base64Data;
  } catch (err) {
    console.error('Base64 upload error:', err.message);
    return base64Data;
  }
};

// POST /api/lost-items/upload (multipart file upload)
router.post('/upload', upload.single('image'), async (req, res) => {
  try {
    const { description, category_name, location_lost, reporter_name, reporter_id } = req.body;
    if (!description || !location_lost) {
      return res.status(400).json({ error: 'Description and location are required' });
    }
    const locationDetails = parseLocationDetails(req.body.location_details);
    const approvedLocation = await requireReportLocation(supabase, location_lost);
    let imageUrl = null;
    if (req.file) {
      imageUrl = await uploadBuffer(req.file.buffer, req.file.mimetype);
      if (!imageUrl) {
        imageUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
      }
    }
    const { count } = await supabase.from('lost_items').select('*', { count: 'exact', head: true });
    const itemId = `LOST-${String((count || 0) + 1).padStart(4, '0')}`;
    const { data, error } = await supabase
      .from('lost_items')
      .insert({
        item_id: itemId, description,
        category_name: category_name || 'Miscellaneous',
        category_icon: '📦',
        location_lost: approvedLocation,
        location_details: locationDetails,
        reporter_name, reporter_id, image: imageUrl, status: 'active',
      })
      .select().single();
    if (error) throw error;

    backgroundTask(prepareReport(supabase, 'lost_items', data.id));
    res.status(201).json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/lost-items
router.get('/', async (req, res) => {
  try {
    const { search, status, category, sort, view } = req.query;
    const columns = view === 'admin' ? 'id,item_id,description,category_id,category_name,category_icon,location_details,last_updated,status,image,image_color,image_icon,resolved_date,cancel_reason,cancellation_actor,location_lost,date_reported,reporter_id,reporter_name' : '*';
    let query = supabase.from('lost_items').select(columns);
    if (status && status !== 'all') query = query.eq('status', status);
    if (category && category !== 'all') query = query.eq('category_name', category);
    const sortField = sort === 'status' ? 'status' : 'date_reported';
    query = query.order(sortField, { ascending: false }).order('id', { ascending: false });
    const data = await readAll(query);
    let filtered = data;
    if (search) {
      const q = search.toLowerCase();
      filtered = data.filter(item =>
        item.description.toLowerCase().includes(q) ||
        (item.item_id && item.item_id.toLowerCase().includes(q)) ||
        (item.reporter_name && item.reporter_name.toLowerCase().includes(q)) ||
        (item.location_lost && item.location_lost.toLowerCase().includes(q))
      );
    }
    res.json(filtered);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/lost-items/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('lost_items')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Lost item not found' });
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /api/lost-items (JSON body with optional base64 image)
router.post('/', async (req, res) => {
  try {
    const { description, category_id, category_name, category_icon, location_lost, reporter_name, reporter_id, image } = req.body;
    if (!description || !location_lost) {
      return res.status(400).json({ error: 'Description and location are required' });
    }
    const locationDetails = parseLocationDetails(req.body.location_details);
    const approvedLocation = await requireReportLocation(supabase, location_lost);
    const imageUrl = await uploadBase64(image);
    const { count } = await supabase.from('lost_items').select('*', { count: 'exact', head: true });
    const itemId = `LOST-${String((count || 0) + 1).padStart(4, '0')}`;
    const { data, error } = await supabase
      .from('lost_items')
      .insert({
        item_id: itemId, description,
        category_id: category_id || null,
        category_name: category_name || 'Miscellaneous',
        category_icon: category_icon || '📦',
        location_lost: approvedLocation,
        location_details: locationDetails,
        reporter_name, reporter_id, image: imageUrl, status: 'active',
      })
      .select().single();
    if (error) throw error;
    // Generate AI embeddings in background (don't block response)
    backgroundTask(prepareReport(supabase, 'lost_items', data.id));
    res.status(201).json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT /api/lost-items/:id/status
router.put('/:id/status', async (req, res) => {
  try {
    const { status, cancel_reason } = req.body;
    if (status === 'cancelled') {
      const report = await cancelItemReport(supabase, {
        table: 'lost_items', id: req.params.id, actorId: req.actor.id, reason: cancel_reason, ownerOnly: false,
      });
      res.locals.activityRecorded = true;
      return res.json(report);
    }
    const { data: current, error: currentError } = await supabase.from('lost_items').select('id,status').eq('id', req.params.id).single();
    if (currentError) throw currentError;
    if (!current) return res.status(404).json({ error: 'Report not found.' });
    validateStatusChange(current.status, status);

    const updates = { status, last_updated: new Date().toISOString() };
    if (status === 'resolved' || status === 'claimed') {
      updates.resolved_date = new Date().toISOString();
    }
    const { data, error } = await supabase
      .from('lost_items')
      .update(updates)
      .eq('id', req.params.id)
      .eq('status', current.status)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(409).json({ error: 'This report changed while saving. Reopen it and try again.' });
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT /api/lost-items/:id
router.put('/:id', createEditReportHandler({ client: supabase, kind: 'lost', uploadImage: uploadBase64, onChange: id => backgroundTask(prepareReport(supabase, 'lost_items', id)) }));

// POST /api/lost-items/:id/claim - FTF verification and claim
router.post('/:id/claim', createRecoveryClaimHandler());

// DELETE /api/lost-items/:id
router.delete('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase.from('lost_items').delete().eq('id', req.params.id).select('id').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Report not found or already deleted.' });
    res.json({ message: 'Lost item deleted successfully' });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

export default router;
