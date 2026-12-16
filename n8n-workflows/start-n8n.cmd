@echo off
rem Starts local n8n at http://localhost:5678 with room for videos.
rem Postiz takes MP4s up to 1 GB; n8n's own limit is 16 MB unless raised here.
set N8N_PAYLOAD_SIZE_MAX=1100
set N8N_FORMDATA_FILE_SIZE_MAX=1100
rem Videos are kept on disk while a run is busy, not in memory.
set N8N_DEFAULT_BINARY_DATA_MODE=filesystem
n8n start
