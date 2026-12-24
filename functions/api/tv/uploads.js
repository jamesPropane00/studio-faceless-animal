const MAX_BYTES = 50 * 1024 * 1024;

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, x-fas-user',
    },
  });
}

function cleanUsername(value) {
  return String(value || '').trim().replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

function cleanText(value, limit) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, limit);
}

function youtubeVideoId(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    const host = url.hostname.toLowerCase();
    let id = '';
    if (host === 'youtu.be') {
      id = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1] || '';
    } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
      if (url.pathname === '/watch') id = url.searchParams.get('v') || '';
      else id = /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1] || '';
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
  } catch { return ''; }
}

function extensionFor(fileName, fileType) {
  const match = String(fileName || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  if (match) return match[1] === 'jpeg' ? 'jpg' : match[1];
  if (String(fileType || '').toLowerCase() === 'video/mp4') return 'mp4';
  if (String(fileType || '').toLowerCase() === 'video/webm') return 'webm';
  if (String(fileType || '').toLowerCase() === 'video/quicktime') return 'mov';
  if (String(fileType || '').toLowerCase() === 'video/x-matroska') return 'mkv';
  return 'mp4';
}

function getUserFromRequest(context) {
  const userHeader = context.request.headers.get('x-fas-user');
  if (!userHeader) return null;
  try {
    return JSON.parse(userHeader);
  } catch {
    return null;
  }
}

function getSupabaseConfig(env) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Missing Supabase config.');
  return { url: String(url).replace(/\/+$/, ''), key };
}

async function supabaseFetch(env, path, options = {}) {
  const config = getSupabaseConfig(env);
  const headers = new Headers(options.headers || {});
  headers.set('apikey', config.key);
  headers.set('Authorization', `Bearer ${config.key}`);
  const res = await fetch(`${config.url}${path}`, { ...options, headers });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data, text, supabaseUrl: config.url };
}

async function getChannels(env, username) {
  const key = getSupabaseConfig(env).key;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
  const publicRes = await supabaseFetch(env, '/rest/v1/tv_channels?select=*&visibility=eq.public&order=is_featured.desc,created_at.desc&limit=100', { headers });
  const mineRes = username
    ? await supabaseFetch(env, `/rest/v1/tv_channels?select=*&username=eq.${encodeURIComponent(username)}&order=created_at.desc&limit=100`, { headers })
    : { data: [] };
  return {
    public: Array.isArray(publicRes.data) ? publicRes.data : [],
    mine: Array.isArray(mineRes.data) ? mineRes.data : [],
  };
}

async function getUploads(env, username) {
  const key = getSupabaseConfig(env).key;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
  const publicRes = await supabaseFetch(env, '/rest/v1/tv_uploads?select=*&visibility=eq.public&status=eq.published&order=created_at.desc&limit=30', { headers });
  const mineRes = username
    ? await supabaseFetch(env, `/rest/v1/tv_uploads?select=*&username=eq.${encodeURIComponent(username)}&order=created_at.desc&limit=30`, { headers })
    : { data: [] };
  return {
    public: Array.isArray(publicRes.data) ? publicRes.data : [],
    mine: Array.isArray(mineRes.data) ? mineRes.data : [],
  };
}

async function readUploadPayload(request) {
  const contentType = String(request.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('file') || form.get('video');
    return {
      source: 'multipart',
      channel_slug: form.get('channel_slug') || form.get('channelSlug') || '',
      title: form.get('title') || '',
      description: form.get('description') || '',
      visibility: form.get('visibility') || 'public',
      publish_to_directory: form.get('publish_to_directory') !== 'false',
      file,
      file_name: form.get('file_name') || (file && file.name) || 'clip.mp4',
      file_type: form.get('file_type') || (file && file.type) || 'video/mp4',
      file_size_bytes: Number(form.get('file_size_bytes') || (file && file.size) || 0),
      source_url: form.get('source_url') || form.get('sourceUrl') || '',
      rights_confirmed: form.get('rights_confirmed') === 'true',
      thumb_url: form.get('thumb_url') || '',
      external_video_id: form.get('external_video_id') || '',
      duration_seconds: form.get('duration_seconds') || null,
    };
  }

  const text = await request.text();
  let body = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      const err = new Error('Upload request was not valid JSON or multipart form data.');
      err.status = 400;
      throw err;
    }
  }
  return { source: 'json', ...body };
}

async function createDirectoryPost(env, username, title, publicSrc) {
  const bodyText = `🎬 "${title}" — @${username} uploaded to Faceless TV.`;
  const signal = await supabaseFetch(env, '/rest/v1/signal_posts?select=id,author_username,body_text,category,media_url,created_at', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify([{
      author_username: username,
      post_type: 'video',
      category: 'video',
      body_text: bodyText,
      media_url: publicSrc,
      moderation_state: 'approved',
      visibility: 'public',
    }]),
  });
  if (signal.ok) return { ok: true, post: Array.isArray(signal.data) ? signal.data[0] : signal.data };

  const board = await supabaseFetch(env, '/rest/v1/board_posts?select=id,username,post_text,category,image_url,created_at', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify([{
      username,
      post_text: bodyText,
      category: 'video',
      image_url: publicSrc,
      is_approved: true,
      visibility_status: 'visible',
    }]),
  });
  return {
    ok: board.ok,
    post: board.ok ? (Array.isArray(board.data) ? board.data[0] : board.data) : null,
    error: board.ok ? null : (board.data?.message || signal.data?.message || 'Directory post failed.'),
  };
}

function ownerChannel() {
  return {
    id: 'owner-faceless-tv',
    channel_slug: 'faceless-animal-studios',
    channel_name: 'Faceless Animal Studios',
    channel_kind: 'owner',
    visibility: 'public',
    description: 'The owner channel that anchors the entire Faceless TV network.',
    username: 'facelessanimalstudios',
    display_name: 'Faceless Animal',
    is_owner: true,
    is_featured: true,
    parent_slug: null,
    invite_code: null,
    cover_url: 'assets/neon-dreams/covers/cover-thumb.jpg',
    external_channel_url: 'https://tv.facelessanimalstudios.com',
  };
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, x-fas-user',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context) {
  try {
    const user = getUserFromRequest(context);
    const username = cleanUsername(user?.username);
    const channels = await getChannels(context.env, username);
    const uploads = await getUploads(context.env, username);

    return json({
      owner: ownerChannel(),
      channels: channels.public,
      mine: channels.mine,
      uploads: uploads.public,
      mine_uploads: uploads.mine,
      session: user ? {
        username: user.username || '',
        display: user.display || user.display_name || user.username || '',
        plan: user.plan || 'free',
        status: user.status || 'free',
      } : null,
    });
  } catch (err) {
    return json({ ok: false, error: err?.message || 'Could not load TV network.' }, 500);
  }
}

export async function onRequestPost(context) {
  try {
    const user = getUserFromRequest(context);
    if (!user) return json({ ok: false, error: 'Sign in first.' }, 401);

    const body = await readUploadPayload(context.request);
    const username = cleanUsername(user.username);
    const channelSlug = cleanText(body.channel_slug || body.channelSlug || '', 80).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    const title = cleanText(body.title, 120);
    const description = cleanText(body.description, 500);
    const visibility = String(body.visibility || 'public').toLowerCase() === 'private' ? 'private' : 'public';
    let publishToDirectory = body.publish_to_directory !== false;
    let fileName = cleanText(body.file_name || 'clip.mp4', 120);
    let fileType = String(body.file_type || 'video/mp4').toLowerCase();
    let sourceUrl = cleanText(body.source_url || body.sourceUrl || '', 500);
    const selectedFile = body.file && typeof body.file.arrayBuffer === 'function' ? body.file : null;

    if (!channelSlug) return json({ ok: false, error: 'Choose a channel.' }, 400);
    if (!title) return json({ ok: false, error: 'Enter a title.' }, 400);
    if (!sourceUrl && !selectedFile) return json({ ok: false, error: 'Select a video file or provide a source URL.' }, 400);
    if (body.file_b64) return json({ ok: false, error: 'Base64 video uploads are no longer supported. Upload the selected File or Blob directly.' }, 400);

    // Link publishing has a separate fail-closed credential check, not just a
    // client-supplied username. Never upload or copy the remote media.
    let externalVideoId = null;
    let accountId = user.account_id || null;
    if (!selectedFile) {
      const id = youtubeVideoId(sourceUrl);
      if (!id) return json({ ok: false, error: 'Use a valid HTTPS YouTube video URL.' }, 400);
      if (body.rights_confirmed !== true || visibility !== 'public') return json({ ok: false, error: 'Confirm you have rights to share a public YouTube video.' }, 400);
      if (!username || typeof user.ph !== 'string' || !user.ph) return json({ ok: false, error: 'Please sign in again before publishing a link.' }, 401);
      const valid = await supabaseFetch(context.env, '/rest/v1/rpc/verify_member_password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_username: username, p_hash: user.ph })
      });
      if (!valid.ok) return json({ ok: false, error: 'Could not verify your account.' }, 503);
      if (valid.data !== true) return json({ ok: false, error: 'Authentication failed. Please sign in again.' }, 401);
      const verified = await supabaseFetch(context.env, '/rest/v1/member_accounts?select=id,username&username=eq.' + encodeURIComponent(username) + '&limit=1');
      if (!verified.ok) return json({ ok: false, error: 'Could not verify your account.' }, 503);
      const member = Array.isArray(verified.data) ? verified.data[0] : null;
      if (!member) return json({ ok: false, error: 'Authentication failed. Please sign in again.' }, 401);
      accountId = member.id;
      externalVideoId = id;
      sourceUrl = 'https://www.youtube.com/watch?v=' + id;
      fileName = 'youtube-' + id;
      fileType = 'text/html';
      publishToDirectory = false; // Board's native media renderer cannot play links.
    } else if (sourceUrl) {
      return json({ ok: false, error: 'Choose a video file or a YouTube link, not both.' }, 400);
    }

    const channelRes = await supabaseFetch(context.env, `/rest/v1/tv_channels?select=*&channel_slug=eq.${encodeURIComponent(channelSlug)}&limit=1`, {
      headers: {
        apikey: getSupabaseConfig(context.env).key,
        Authorization: `Bearer ${getSupabaseConfig(context.env).key}`,
      },
    });
    if (!channelRes.ok) return json({ ok: false, error: 'Could not verify the destination channel.' }, 503);
    const channel = Array.isArray(channelRes.data) ? channelRes.data[0] : null;
    if (!channel && channelSlug !== 'faceless-animal-studios') {
      return json({ ok: false, error: 'Channel not found.' }, 404);
    }
    // The existing network exposes a synthetic main channel rather than a
    // database row. Only the verified studio owner may link there.
    if (!channel && externalVideoId && username !== 'jamespropane00') {
      return json({ ok: false, error: 'Only the studio owner may link to the main channel.' }, 403);
    }
    if (channel && cleanUsername(channel.username) !== username) {
      return json({ ok: false, error: 'You can only upload to your own channel.' }, 403);
    }

    if (externalVideoId) {
      const filters = 'select=*&storage_path=is.null&external_video_id=eq.' + encodeURIComponent(externalVideoId) +
        '&channel_slug=eq.' + encodeURIComponent(channelSlug) + '&username=eq.' + encodeURIComponent(username) + '&limit=1';
      const existing = await supabaseFetch(context.env, '/rest/v1/tv_uploads?' + filters);
      if (!existing.ok) return json({ ok: false, error: 'Could not check whether this video is already linked.' }, 503);
      if (Array.isArray(existing.data) && existing.data.length) return json({ ok: true, upload: existing.data[0], already_linked: true, storage_path: null, file_size: 0 });
    }

    let storagePath = null;
    let publicSrc = sourceUrl || null;
    const fileSize = externalVideoId ? 0 : (Number(body.file_size_bytes || selectedFile?.size || 0) || null);

    if (selectedFile) {
      if (selectedFile.size > MAX_BYTES) {
        return json({ ok: false, error: 'File too large. Max upload size is 50MB.' }, 413);
      }

      const ext = extensionFor(fileName, fileType);
      const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'clip';
      storagePath = `tv/${username}/${Date.now()}-${safeName}.${ext}`;

      const upload = await supabaseFetch(context.env, `/storage/v1/object/tv-media/${storagePath}`, {
        method: 'POST',
        headers: {
          'Content-Type': fileType,
          'x-upsert': 'false',
        },
        body: selectedFile,
      });

      if (!upload.ok) {
        console.error('[tv upload] Supabase storage error:', upload.status, upload.data || upload.text);
        return json({ ok: false, error: upload.data?.message || upload.text || 'Storage upload failed.' }, 500);
      }

      publicSrc = `${getSupabaseConfig(context.env).url}/storage/v1/object/public/tv-media/${storagePath}`;
    }

    const insertRow = {
      account_id: accountId,
      username,
      channel_id: channel?.id || null,
      channel_slug: channelSlug,
      title,
      description,
      visibility,
      status: 'published',
      file_name: fileName,
      file_type: fileType,
      file_size_bytes: fileSize,
      storage_path: storagePath,
      source_url: publicSrc,
      thumb_url: externalVideoId ? null : (body.thumb_url || null),
      external_video_id: externalVideoId || body.external_video_id || null,
      external_video_url: publicSrc,
      duration_seconds: body.duration_seconds || null,
      is_published: true,
      publish_at: new Date().toISOString(),
    };

    const insert = await supabaseFetch(context.env, '/rest/v1/tv_uploads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify([insertRow]),
    });

    if (!insert.ok) {
      if (storagePath) {
        await supabaseFetch(context.env, `/storage/v1/object/tv-media/${storagePath}`, { method: 'DELETE' });
      }
      console.error('[tv upload] Supabase insert error:', insert.status, insert.data || insert.text);
      return json({ ok: false, error: insert.data?.message || insert.text || 'Could not save upload.' }, 500);
    }

    const directoryPost = visibility === 'public' && publishToDirectory
      ? await createDirectoryPost(context.env, username, title, publicSrc)
      : { ok: false, post: null, error: null };
    const savedUpload = Array.isArray(insert.data) ? insert.data[0] : insert.data;
    return json({
      ok: true,
      upload: savedUpload,
      storage_path: storagePath,
      public_url: publicSrc,
      file_size: fileSize,
      mime_type: fileType,
      directory_post_created: directoryPost.ok,
      directory_post: directoryPost.post || null,
      warning: directoryPost.ok || visibility !== 'public' || !publishToDirectory ? null : directoryPost.error,
    });
  } catch (err) {
    return json({ ok: false, error: err?.message || 'Upload failed.' }, err?.status || 500);
  }
}
