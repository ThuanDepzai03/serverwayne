update storage.buckets
set allowed_mime_types = array['application/octet-stream', 'application/x-msdownload']
where id = 'fps-app';
