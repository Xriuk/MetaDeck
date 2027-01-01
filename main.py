import json
import os
import decky # type: ignore
import pycdlib # type: ignore
import subprocess
import xmltodict # type: ignore
import urllib.request
import socket
import zipfile
import sqlite3
import ssl
import struct
import mmap
import re
import logging
import math
import base64
import shutil
from pathlib import Path
from datetime import datetime, timezone, timedelta
from typing import Dict, Tuple
from helpers import get_ssl_context # type: ignore
from Crypto.Cipher import AES

import time
import uuid
import aiohttp # type: ignore

logging.basicConfig(
	filename="/tmp/metadeck.log",
	format='[MetaDeck] %(asctime)s %(levelname)s %(message)s',
	filemode='w+',
	force=True
)
logger = logging.getLogger()
logger.setLevel(logging.DEBUG)  # can be changed to logging.DEBUG for debugging issues

SFO_MAGIC = b"\x00\x50\x53\x46" # PSF

TROPHYTRP_ENTRY_SIZE = 64
TROPHYTRP_MAX_ENTRIES = 4096
TROPHYTRP_HEADER_SIZE_V1_2 = 64
TROPHYTRP_HEADER_SIZE_V3 = 96
TROPHYTRP_MAGIC = b"\xDC\xA2\x4D\x00"

TROPUSR_HEADER_SIZE = 48
TROPUSR_TABLE_HEADER_SIZE = 32
TROPUSR_MAGIC = b"\x81\x8F\x54\xAD"
TROPHY_STATE_ENTRY_HEADER_SIZE = 16
TROPHY_STATE_TABLE_TYPE = 6
TROPHY_STATE_ENTRY_CONTENTS_SIZE = 96
TROPHY_STATE_ENTRY_SIZE = TROPHY_STATE_ENTRY_HEADER_SIZE + TROPHY_STATE_ENTRY_CONTENTS_SIZE

SHADPS4_NPBIND_MAGIC = b"\xD2\x94\xA0\x18"
SHADPS4_TROPHY_KEY = bytes([
	0x21, 0xF4, 0x1A, 0x6B, 0xAD, 0x8A, 0x1D, 0x3E,
	0xCA, 0x7A, 0xD5, 0x86, 0xC1, 0x01, 0xB7, 0xA9
])

PSVITA_TROPUSR_FILE_SIZE = 1648
PSVITA_TROPUSR_MAGIC = b"\x9A\x81\xD5\x12"
PSVITA_MAX_TROPHIES = 128 # 4x 32bit unlock masks


GDFX_MAGIC = b"MICROSOFT*XBOX*MEDIA"
SECTOR_SIZE = 2048
BASE_SECTOR = 0x20

class CleanedTextStream:
    def __init__(self, file_obj):
        self.file = file_obj

    def read(self, size=-1):
        chunk = self.file.read(size)
        if not chunk:
            return ""
        return chunk.replace('\u2028', '\n').replace('\u2029', '\n')

class Plugin:
	egs_nsl: Dict[str, Dict[str, any]] | None = None # type: ignore
	gog_nsl: Dict[int, Dict[str, any]] | None = None # type: ignore


	egs_her: Dict[str, Dict[str, any]] | None = None # type: ignore
	gog_her: Dict[int, Dict[str, any]] | None = None # type: ignore


	config_buffer: str = ""
	config_chunks: int = 0
	config_packet_size: int = 1000

	async def start_read_config(self, packet_size = 1000) -> int:
		if Plugin.config_chunks != 0:
			return -1

		Plugin.config_buffer = ""
		Plugin.config_chunks = 0
		Plugin.config_packet_size = packet_size

		path = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json")
		if not os.path.isfile(path):
			return 0

		with open(path, "r") as f:
			config = json.load(f)
			Plugin.config_buffer = json.dumps(config)
			Plugin.config_chunks = math.ceil(len(Plugin.config_buffer) / float(Plugin.config_packet_size))
			return Plugin.config_chunks

	async def read_config(self, chunk) -> str:
		if chunk < Plugin.config_chunks - 1:
			return Plugin.config_buffer[chunk * Plugin.config_packet_size : (chunk + 1) * Plugin.config_packet_size]
		else:
			Plugin.config_chunks = 0
			config = Plugin.config_buffer[chunk * Plugin.config_packet_size :]
			Plugin.config_buffer = ""
			return config

	async def start_write_config(self, chunks) -> bool:
		if Plugin.config_chunks != 0:
			return False

		Plugin.config_buffer = ""
		Plugin.config_chunks = chunks
		return True

	async def write_config(self, chunk, data) -> None:
		Plugin.config_buffer += data
		if chunk >= Plugin.config_chunks - 1:
			Plugin.config_chunks = 0
			config = json.loads(Plugin.config_buffer)
			Plugin.config_buffer = ""
			with open(os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json"), "w") as f:
				json.dump(config, f, indent="\t")


	cache_buffer: str = ""
	cache_chunks: int = 0
	cache_packet_size: int = 1000

	async def start_read_cache(self, packet_size = 1000) -> int:
		if Plugin.cache_chunks != 0:
			return -1

		Plugin.cache_buffer = ""
		Plugin.cache_chunks = 0
		Plugin.cache_packet_size = packet_size

		path = os.path.join(decky.DECKY_PLUGIN_RUNTIME_DIR, "cache.json")
		if not os.path.isfile(path):
			return 0

		with open(path, "r") as f:
			cache = json.load(f)
			Plugin.cache_buffer = json.dumps(cache)
			Plugin.cache_chunks = math.ceil(len(Plugin.cache_buffer) / float(Plugin.cache_packet_size))
			return Plugin.cache_chunks

	async def read_cache(self, chunk) -> str:
		if chunk < Plugin.cache_chunks - 1:
			return Plugin.cache_buffer[chunk * Plugin.cache_packet_size : (chunk + 1) * Plugin.cache_packet_size]
		else:
			Plugin.cache_chunks = 0
			cache = Plugin.cache_buffer[chunk * Plugin.cache_packet_size :]
			Plugin.cache_buffer = ""
			return cache

	async def start_write_cache(self, chunks) -> bool:
		if Plugin.cache_chunks != 0:
			return False

		Plugin.cache_buffer = ""
		Plugin.cache_chunks = chunks
		return True

	async def write_cache(self, chunk, data) -> None:
		Plugin.cache_buffer += data
		if chunk >= Plugin.cache_chunks - 1:
			Plugin.cache_chunks = 0
			cache = json.loads(Plugin.cache_buffer)
			Plugin.cache_buffer = ""
			with open(os.path.join(decky.DECKY_PLUGIN_RUNTIME_DIR, "cache.json"), "w") as f:
				json.dump(cache, f, indent="\t")


	async def read_file(self, path: str) -> str:
		with open(path, "r") as f:
			return f.read()

	async def file_size(self, path: str) -> int:
		if os.path.exists(path):
			return os.path.getsize(path)
		else:
			return 0

	async def file_date(self, path: str) -> int:
		if os.path.exists(path):
			return int(os.path.getctime(path))
		else:
			return 0

	async def directory_size(self, path: str) -> int:
		total_size = 0
		if os.path.exists(path):
			for dirpath, dirnames, filenames in os.walk(path):
				for f in filenames:
					fp = os.path.join(dirpath, f)
					# Skip if it is symbolic link
					if not os.path.islink(fp):
						total_size += os.path.getsize(fp)
		return total_size

	async def nsl_egs_data(self, id: str) -> dict | None:
		if Plugin.egs_nsl is not None and id in Plugin.egs_nsl:
			return Plugin.egs_nsl[id]

	async def nsl_gog_data(self, id: int) -> dict | None:
		if Plugin.gog_nsl is not None and id in Plugin.gog_nsl:
			return Plugin.gog_nsl[id]

	async def heroic_egs_data(self, id: str) -> dict | None:
		if Plugin.egs_her is not None and id in Plugin.egs_her:
			return Plugin.egs_her[id]

	async def heroic_gog_data(self, id: int) -> dict | None:
		if Plugin.gog_her is not None and id in Plugin.gog_her:
			return Plugin.gog_her[id]


	async def get_base64_png(self, url: str) -> str:
		ssl_backup = ssl._create_default_https_context

		ssl._create_default_https_context = get_ssl_context

		try:
			temp_filename = urllib.request.urlretrieve(url)[0]

			with open(temp_filename, "rb") as banner_file:
				banner_bytes = banner_file.read()
				encoded_string = base64.b64encode(banner_bytes).decode('utf-8')
				return "data:image/png;base64," + encoded_string
		except:
			return ""
		finally:
			ssl._create_default_https_context = ssl_backup


	# REF: https://github.com/justin-delano/PlayniteAchievements/blob/24b1bcab770277a645ef93f52795823739e0ae0e/source/Providers/RPCS3/Rpcs3TrpArchiveReader.cs#L46
	# https://www.psdevwiki.com/ps4/Trophy00.trp
	def playstation_parse_trp_directory(self, trp_bytes: bytes) -> Dict[str, Tuple[int, int]]:
		magic = trp_bytes[0:4]
		if magic != TROPHYTRP_MAGIC:
			raise ValueError(f"Invalid TRP magic header: {magic.hex()}")

		# Header unpacked according to PS3 TRP structure (Big-Endian)
		# Version (4B), File size (8B), Element Count (4B)...
		version, _, element_count = struct.unpack(">IQI", trp_bytes[4:20])

		if element_count > TROPHYTRP_MAX_ENTRIES:
			raise ValueError("Too many entries in TRP archive.")

		# https://www.psdevwiki.com/ps3/TROPHY.TRP
		# https://www.psdevwiki.com/ps4/Trophy00.trp
		header_size = TROPHYTRP_HEADER_SIZE_V1_2 if version <= 2 else TROPHYTRP_HEADER_SIZE_V3

		file_directory = {}
		current_offset = header_size

		for _ in range(element_count):
			entry_data = trp_bytes[current_offset : current_offset + TROPHYTRP_ENTRY_SIZE]
			if len(entry_data) < TROPHYTRP_ENTRY_SIZE:
				break

			# 32-byte null-padded filename, 8-byte offset, 8-byte size
			raw_name, offset, size = struct.unpack(">32sQQ", entry_data[0:48])
			filename = raw_name.split(b"\x00")[0].decode("ascii", errors="ignore")

			file_directory[filename] = (offset, size)
			current_offset += TROPHYTRP_ENTRY_SIZE

		return file_directory

	def playstation_get_all_trophies_file(self, file_bytes: bytes):
		result = {'trophies': []}

		trophyconf = xmltodict.parse(file_bytes, force_list=['group', 'trophy'])['trophyconf'] # type: ignore
		if 'npcommid' in trophyconf:
			result['npcommid'] = trophyconf['npcommid'] # type: ignore
		if 'title-name' in trophyconf:
			if not 'game' in result:
				result['game'] = {} # type: ignore
			result['game']['name'] = trophyconf['title-name'] # type: ignore
		if 'title-detail' in trophyconf:
			if not 'game' in result:
				result['game'] = {} # type: ignore
			result['game']['detail'] = trophyconf['title-detail'] # type: ignore
		if 'group' in trophyconf:
			for group in trophyconf['group']:
				if not 'groups' in result:
					result['groups'] = [] # type: ignore
				result['groups'].append({
					'id': group['@id'],
					'name': group['name'] if 'name' in group else None,
					'detail': group['detail'] if 'detail' in group else None
				})
		if 'trophy' in trophyconf:
			for trophy in trophyconf['trophy']:
				res = {
					'id': trophy['@id'],
					'hidden': trophy['@hidden'] != 'no' if '@hidden' in trophy else None,
					'type': trophy['@ttype'],
					'name':  trophy['name'] if 'name' in trophy else '',
					'detail':  trophy['detail'] if 'detail' in trophy else '',
					'pid': trophy['@pid'] if '@pid' in trophy else None,
					'gid': trophy['@gid'] if '@gid' in trophy else None
				}

				# Unlock data (PS4)
				if '@unlockstate' in trophy:
					res['unlockstate'] = trophy['@unlockstate']
				if '@timestamp' in trophy:
					res['timestamp'] = trophy['@timestamp']

				result['trophies'].append(res)

		return result
	
	def playstation_get_icon_game(self, trp_path: str, type: str, id: str) -> str:
		trp_bytes = None
		trp = {}
		try:
			with open(trp_path, 'rb') as file:
				trp_bytes = file.read()
				trp = Plugin.playstation_parse_trp_directory(self, trp_bytes)
		except:
			return ''
		
		# Icons are not encrypted, so they can be used for PS3 and PS4
		if f'{type}{id}.PNG' in trp:
			entry = trp[f'{type}{id}.PNG']
			encoded_string = base64.b64encode(trp_bytes[entry[0]:entry[0] + entry[1]]).decode('utf-8')
			return "data:image/png;base64," + encoded_string
		else:
			return ''

	def playstation_merge_lang_result(self, result: dict, lang_result: dict) -> None:
		if 'game' in lang_result:
			if 'name' in lang_result['game']:
				if not 'game' in result:
					result['game'] = {} # type: ignore
				result['game']['name'] = lang_result['game']['name'] # type: ignore
			if 'detail' in lang_result['game']:
				if not 'game' in result:
					result['game'] = {} # type: ignore
				result['game']['detail'] = lang_result['game']['detail'] # type: ignore

		if 'groups' in lang_result and len(lang_result['groups']) > 0:
			for group in lang_result['groups']:
				if not 'id' in group:
					continue
				
				for original_group in result['groups']:
					if 'id' in original_group and original_group['id'] == group['id']:
						if 'name' in group:
							original_group['name'] = group['name']
						if 'detail' in group:
							original_group['detail'] = group['detail']
						break

		if 'trophies' in lang_result and len(lang_result['trophies']) > 0:
			for trophy in lang_result['trophies']:
				if not 'id' in trophy:
					continue
				
				for original_trophy in result['trophies']:
					if 'id' in original_trophy and original_trophy['id'] == trophy['id']:
						if 'name' in trophy:
							original_trophy['name'] = trophy['name']
						if 'detail' in trophy:
							original_trophy['detail'] = trophy['detail']
						break


	async def rpcs3_get_titleid(self, rom_path: str) -> str | None:
		path = rom_path + "/PARAM.SFO"
		if not os.path.isfile(path):
			return None

		with open(path, 'rb') as file:
			sfo_bytes = file.read()
			if sfo_bytes[0:4] != SFO_MAGIC:
				return None

			key_table_start, data_table_start, tables_entries = struct.unpack_from("<III", sfo_bytes, 8)

			# Loop through keys to find TITLE_ID
			title_id_index = -1
			index = 0
			start = key_table_start
			while index < tables_entries:
				end = start
				while end < len(sfo_bytes) and sfo_bytes[end] != 0:
					end += 1
				key = sfo_bytes[start:end].decode('utf-8', errors="ignore")
				if key == "TITLE_ID":
					title_id_index = index
					break
				index += 1
				start = end + 1

			if title_id_index == -1:
				return None

			# Retrieve the data offset inside index
			title_id_index_table_offset = 20 + (title_id_index * 16)
			_, data_fmt, _, _, data_offset = struct.unpack_from("<HHIII", sfo_bytes, title_id_index_table_offset)
			if data_fmt != 516: # Assert for utf-8 b'\x04\x02'
				return None

			# Find the entry inside data to retrieve the value
			title_id_data_table_offset = data_table_start + data_offset
			start = title_id_data_table_offset
			end = start
			while end < len(sfo_bytes) and sfo_bytes[end] != 0:
				end += 1
			return sfo_bytes[start:end].decode('utf-8', errors="ignore")

	async def rpcs3_check_user_path(self, user_path: str) -> str | None:
		user_path = user_path + "/localusername"
		if not os.path.isfile(user_path):
			return None

		with open(user_path, 'r') as file:
			return file.read()

	async def rpcs3_check_hdd_path(self, hdd_path: str) -> bool:
		return os.path.isdir(hdd_path)
	
	async def rpcs3_get_trophy_dir_paths(self, rom_path: str) -> list[str]:
		if rom_path is None or rom_path == "":
			return []
			
		dir = rom_path + "/TROPDIR"
		if not os.path.isdir(dir):
			return []

		return next(os.walk(dir))[1]
	
	async def rpcs3_get_all_trophies_user(self, user_path: str, trophy_id: str) -> str:
		path = user_path + "/trophy/" + trophy_id + "/TROPCONF.SFM"
		if not os.path.isfile(path):
			result = {'trophies': []}
			return json.dumps(result)

		with open(path, 'rb') as file:
			return json.dumps(Plugin.playstation_get_all_trophies_file(self, file.read()))
	
	async def rpcs3_get_all_trophies_game(self, trp_path: str, locale: str) -> str:
		result = {'trophies': []}

		trp_bytes = None
		trp = {}
		try:
			with open(trp_path, 'rb') as file:
				trp_bytes = file.read()
				trp = Plugin.playstation_parse_trp_directory(self, trp_bytes)
		except:
			return json.dumps(result)

		# Load info from TROPCONF.SFM
		if 'TROPCONF.SFM' in trp:
			entry = trp['TROPCONF.SFM']
			result = Plugin.playstation_get_all_trophies_file(self, trp_bytes[entry[0]:entry[0] + entry[1]])

		# Try retrieving in order: the requested language, English or default
		if 'trophies' in result and len(result['trophies']) > 0:
			lang_result = {'trophies': []}
			if f'TROP_{locale}.SFM' in trp:
				entry = trp[f'TROP_{locale}.SFM']
				lang_result = Plugin.playstation_get_all_trophies_file(self, trp_bytes[entry[0]:entry[0] + entry[1]])
			elif locale != '01' and locale != '18' and ('TROP_01.SFM' in trp or 'TROP_18.SFM' in trp):
				entry = trp[f'TROP_{('01' if 'TROP_01.SFM' in trp else '18')}.SFM']
				lang_result = Plugin.playstation_get_all_trophies_file(self, trp_bytes[entry[0]:entry[0] + entry[1]])
			elif 'TROP.SFM' in trp:
				entry = trp['TROP.SFM']
				lang_result = Plugin.playstation_get_all_trophies_file(self, trp_bytes[entry[0]:entry[0] + entry[1]])

			Plugin.playstation_merge_lang_result(self, result, lang_result)

		return json.dumps(result)

	def rpcs3_get_icon_user(self, user_path: str, trophy_id: str, type: str, id: str) -> str:
		path = user_path + "/trophy/" + trophy_id + "/" + type + id + ".PNG"
		if not os.path.isfile(path):
			return ''
		
		with open(path, "rb") as image_file:
			encoded_string = base64.b64encode(image_file.read()).decode('utf-8')
			return "data:image/png;base64," + encoded_string

	async def rpcs3_get_trophy_icon_user(self, user_path: str, trophy_id: str, id: str) -> str:
		return Plugin.rpcs3_get_icon_user(self, user_path, trophy_id, 'TROP', id)

	async def rpcs3_get_trophy_icon_game(self, trp_path: str, id: str) -> str:
		return Plugin.playstation_get_icon_game(self, trp_path, 'TROP', id)

	async def rpcs3_get_group_icon_user(self, user_path: str, trophy_id: str, id: str) -> str:
		return Plugin.rpcs3_get_icon_user(self, user_path, trophy_id, 'GR', id)
	
	async def rpcs3_get_group_icon_game(self, trp_path: str, id: str) -> str:
		return Plugin.playstation_get_icon_game(self, trp_path, 'GR', id)

	async def rpcs3_get_all_trophies_status(self, user_path: str, trophy_id: str) -> str:
		parsed_states = {}

		path = user_path + "/trophy/" + trophy_id + "/TROPUSR.DAT"
		if not os.path.isfile(path):
			return json.dumps(parsed_states)

		data = None
		with open(path, 'rb') as file:
			data = file.read()

		if data is None or len(data) < TROPUSR_HEADER_SIZE:
			raise ValueError("file is shorter than the TROPUSR header")

		magic = data[0:4]
		if magic != TROPUSR_MAGIC:
			raise ValueError("unexpected file magic " + magic.hex())

		table_count = struct.unpack_from(">I", data, 8)[0]
		max_tables = (len(data) - TROPUSR_HEADER_SIZE) // TROPUSR_TABLE_HEADER_SIZE
		if table_count == 0 or table_count > max_tables:
			raise ValueError("invalid table count " + str(table_count))

		table6_seen = False

		for table_index in range(table_count):
			table_offset = TROPUSR_HEADER_SIZE + (table_index * TROPUSR_TABLE_HEADER_SIZE)
			if (TROPUSR_TABLE_HEADER_SIZE < 0 or
				table_offset > len(data) or
				TROPUSR_TABLE_HEADER_SIZE > len(data) - table_offset):
				raise ValueError("table header extends beyond the file")

			table_type, contents_size = struct.unpack_from(">II", data, table_offset)
			entry_count = struct.unpack_from(">I", data, table_offset + 12)[0]
			entries_offset = struct.unpack_from(">Q", data, table_offset + 16)[0]

			if contents_size > 0x7FFFFFFF - TROPHY_STATE_ENTRY_HEADER_SIZE:
				raise ValueError("entry size is too large")

			entry_size = contents_size + TROPHY_STATE_ENTRY_HEADER_SIZE
			bytes_len = len(data)

			if (entry_size <= 0 or 
				entries_offset > bytes_len or 
				(entry_count > 0 and (
					entry_size > bytes_len or 
					entry_count > (bytes_len - entries_offset) // entry_size
				))):
				raise ValueError("table entries extend beyond the file")

			if table_type != TROPHY_STATE_TABLE_TYPE:
				continue

			if table6_seen or contents_size != TROPHY_STATE_ENTRY_CONTENTS_SIZE:
				msg = "multiple trophy-state tables" if table6_seen else "unexpected trophy-state entry size"
				raise ValueError(msg)

			table6_seen = True
			for entry_index in range(entry_count):
				entry_offset = entries_offset + (entry_index * TROPHY_STATE_ENTRY_SIZE)
				if (TROPHY_STATE_ENTRY_SIZE < 0 or
					entry_offset > len(data) or
					TROPHY_STATE_ENTRY_SIZE > len(data) - entry_offset):
					raise ValueError("trophy-state entry extends beyond the file")

				entry_type, entry_contents_size = struct.unpack_from(">II", data, entry_offset)
				if entry_type != TROPHY_STATE_TABLE_TYPE or entry_contents_size != TROPHY_STATE_ENTRY_CONTENTS_SIZE:
					raise ValueError("invalid trophy-state entry header: " + str(entry_index) + " -> " + str(entry_offset))

				trp_id = struct.unpack_from(">I", data, entry_offset + 16)[0]
				if trp_id > 0x7FFFFFFF or trp_id in parsed_states:
					msg = "trophy id is out of range" if trp_id > 0x7FFFFFFF else "duplicate trophy id"
					raise ValueError(msg)

				trophy_state = struct.unpack_from(">I", data, entry_offset + 20)[0]
				timestamp2 = struct.unpack_from(">Q", data, entry_offset + 40)[0]
				unlock_time_utc = None

				if trophy_state != 0 and timestamp2 > 0:
					# C# Ticks max value conversion check (100-nanosecond ticks)
					if timestamp2 > 315537897599999999:
						raise ValueError("unlock timestamp is out of range")
					
					# Convert 100-ns ticks (timestamp2 * 10) to Python datetime
					dot_net_epoch = datetime(1, 1, 1, tzinfo=timezone.utc)
					unlock_time_utc = dot_net_epoch + timedelta(microseconds=(timestamp2 * 10) // 10)

				parsed_states[str(trp_id).zfill(3)] = {
					'unlocked': (trophy_state != 0),
					'unlock_time_utc': unlock_time_utc.timestamp() if not unlock_time_utc is None else None
				}

		if not table6_seen:
			raise ValueError("trophy-state table is missing")

		return json.dumps(parsed_states)

	async def rpcs3_check_rap_file(self, user_path: str, content_id: str) -> bool:
		return os.path.isfile(user_path + "/exdata/" + content_id + ".rap")


	async def shadps4_get_titleid(self, shortcut_path: str) -> str | None:
		if not os.path.isfile(shortcut_path):
			return None

		with open(shortcut_path, 'r') as file:
			match = re.search(r'\/home\/deck\/.+\/(.+)\/eboot\.bin', file.read())
			if match is not None:
				return match.group(1)

		return None

	async def shadps4_check_user_path(self, user_path: str) -> bool:
		return os.path.isdir(user_path + "/savedata")

	async def shadps4_check_roms_path(self, roms_path: str) -> bool:
		return os.path.isdir(roms_path + "/shortcuts")

	async def shadps4_check_dlcs_path(self, dlcs_path: str) -> bool:
		return os.path.isdir(dlcs_path)

	async def shadps4_get_trophy_dir_files(self, rom_path: str) -> list[str]:
		if rom_path is None or rom_path == "":
			return []
			
		dir = rom_path + "/sce_sys/trophy"
		if not os.path.isdir(dir):
			return []

		files = next(os.walk(dir))[2]
		files.sort()

		return files

	async def shadps4_get_trophy_ids(self, rom_path: str) -> list[str]:
		if rom_path is None or rom_path == "":
			return []
			
		file_path = rom_path + "/sce_sys/npbind.dat"
		if not os.path.isfile(file_path):
			return []

		ids = []

		with open(file_path, 'rb') as file:
			npbind_bytes = file.read()

			magic = npbind_bytes[0:4]
			if magic != SHADPS4_NPBIND_MAGIC:
				raise ValueError(f"Invalid npbind magic header: {magic.hex()}")

			# Version (4B), File size (8B), Entry size (8B), Entry count (8B)
			entry_size, entry_count = struct.unpack(">QQ", npbind_bytes[16:32])

			current_offset = 128

			for _ in range(entry_count):
				entry_data = npbind_bytes[current_offset : current_offset + entry_size]
				if len(entry_data) < entry_size:
					break

				block_offset = 0

				for _ in range(4):
					block_type, block_size = struct.unpack(">HH", entry_data[block_offset : block_offset + 4])
					if block_type == 16:
						ids.append(entry_data[block_offset + 4 : block_offset + 4 + block_size].decode('ascii'))
						break

					block_offset += 4 + block_size

				current_offset += entry_size

		return ids

	# https://github.com/seregonwar/PkgToolBox/blob/cd6827050c4922908882cedaf18dd560602f4ce5/Utilities/Trophy/ESMFDecrypter.py#L28
	def shadps4_decrypt_esfm_file(self, encrypted_data: bytes, trophy_id: str) -> bytes:
		iv_zero = bytes([0] * 16)
		cipher = AES.new(SHADPS4_TROPHY_KEY, AES.MODE_CBC, iv_zero)
		key = cipher.encrypt(trophy_id.ljust(16, '\0').encode())

		try:
			iv = encrypted_data[:16]
			dec = AES.new(key, AES.MODE_CBC, iv).decrypt(encrypted_data[16:])
			return ''.join(chr(b) for b in dec if 32 <= b <= 126 or b in (9, 10, 13)).encode('utf-8')
		except Exception:
			iv = iv_zero
			dec = AES.new(key, AES.MODE_CBC, iv).decrypt(encrypted_data)
			return ''.join(chr(b) for b in dec if 32 <= b <= 126 or b in (9, 10, 13)).encode('utf-8')

	async def shadps4_get_all_trophies_installed(self, user_path: str, trophy_id: str, locale: str) -> str:
		result = {'trophies': []}

		# Like /home/deck/.local/share/shadPS4/home/1000 -> Like /home/deck/.local/share/shadPS4/trophy/<trophy_id>/Xml/
		path = user_path + "/../../trophy/" + trophy_id + "/Xml/"
		if not os.path.isdir(path):
			return json.dumps(result)

		# Load info from TROPCONF.XML
		if os.path.isfile(path + "TROPCONF.XML"):
			try:
				with open(path + "TROPCONF.XML", 'rb') as file:
					file_bytes = file.read()
					result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
			except:
				return json.dumps(result)

		# Try retrieving in order: the requested language, English or default
		if 'trophies' in result and len(result['trophies']) > 0:
			lang_result = {'trophies': []}
			if os.path.isfile(path + f'TROP_{locale}.XML'):
				try:
					with open(path + f'TROP_{locale}.XML', 'rb') as file:
						file_bytes = file.read()
						lang_result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				except:
					return json.dumps(result)
			elif locale != '01' and locale != '18' and (os.path.isfile(path + 'TROP_01.XML') or os.path.isfile(path + 'TROP_18.XML')):
				try:
					with open(path + f'TROP_{('01' if os.path.isfile(path + 'TROP_01.XML') else '18')}.XML', 'rb') as file:
						file_bytes = file.read()
						lang_result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				except:
					return json.dumps(result)
			elif os.path.isfile(path + 'TROP.XML'):
				try:
					with open(path + 'TROP.XML', 'rb') as file:
						file_bytes = file.read()
						lang_result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				except:
					return json.dumps(result)

			Plugin.playstation_merge_lang_result(self, result, lang_result)

		return json.dumps(result)

	# trophy_id used for decryption/validation only, trp_path should already point to the correct trophy_id file
	async def shadps4_get_all_trophies_game(self, trp_path: str, trophy_id: str, locale: str) -> str:
		result = {'trophies': []}

		trp_bytes = None
		trp = {}
		try:
			with open(trp_path, 'rb') as file:
				trp_bytes = file.read()
				trp = Plugin.playstation_parse_trp_directory(self, trp_bytes)
		except:
			return json.dumps(result)

		# Decrypt and load info from TROPCONF.ESFM (we also check that npcommid matches)
		if 'TROPCONF.ESFM' in trp:
			entry = trp['TROPCONF.ESFM']
			tmp_res = Plugin.playstation_get_all_trophies_file(self, Plugin.shadps4_decrypt_esfm_file(self, trp_bytes[entry[0]:entry[0] + entry[1]], trophy_id))
			if not 'npcommid' in tmp_res or tmp_res['npcommid'] == trophy_id:
				result = tmp_res
		
		# Try retrieving in order: the requested language, English or default (we also check that npcommid matches)
		if 'trophies' in result and len(result['trophies']) > 0:
			lang_result = {'trophies': []}
			if f'TROP_{locale}.ESFM' in trp:
				entry = trp[f'TROP_{locale}.ESFM']
				tmp_res = Plugin.playstation_get_all_trophies_file(self, Plugin.shadps4_decrypt_esfm_file(self, trp_bytes[entry[0]:entry[0] + entry[1]], trophy_id))
				if not 'npcommid' in tmp_res or tmp_res['npcommid'] == trophy_id:
					lang_result = tmp_res
			elif 'TROP.ESFM' in trp:
				entry = trp['TROP.ESFM']
				tmp_res = Plugin.playstation_get_all_trophies_file(self, Plugin.shadps4_decrypt_esfm_file(self, trp_bytes[entry[0]:entry[0] + entry[1]], trophy_id))
				if not 'npcommid' in tmp_res or tmp_res['npcommid'] == trophy_id:
					lang_result = tmp_res

			Plugin.playstation_merge_lang_result(self, result, lang_result)

		return json.dumps(result)

	def shadps4_get_icon_installed(self, user_path: str, trophy_id: str, type: str, id: str) -> str:
		# Like /home/deck/.local/share/shadPS4/home/1000 -> Like /home/deck/.local/share/shadPS4/trophy/<trophy_id>/Icons/
		path = user_path + "/../../trophy/" + trophy_id + "/Icons/" + type + id + ".PNG"
		if not os.path.isfile(path):
			return ''
		
		with open(path, "rb") as image_file:
			encoded_string = base64.b64encode(image_file.read()).decode('utf-8')
			return "data:image/png;base64," + encoded_string

	async def shadps4_get_trophy_icon_installed(self, user_path: str, trophy_id: str, id: str) -> str:
		return Plugin.shadps4_get_icon_installed(self, user_path, trophy_id, 'TROP', id)

	async def shadps4_get_trophy_icon_game(self, trp_path: str, id: str) -> str:
		return Plugin.playstation_get_icon_game(self, trp_path, 'TROP', id)
	
	async def shadps4_get_group_icon_installed(self, user_path: str, trophy_id: str, id: str) -> str:
		return Plugin.shadps4_get_icon_installed(self, user_path, trophy_id, 'GR', id)
	
	async def shadps4_get_group_icon_game(self, trp_path: str, id: str) -> str:
		return Plugin.playstation_get_icon_game(self, trp_path, 'GR', id)

	async def shadps4_get_all_trophies_status(self, user_path: str, trophy_id: str) -> str:
		parsed_states = {}

		path = user_path + "/trophy/" + trophy_id + ".xml"
		if not os.path.isfile(path):
			return json.dumps(parsed_states)

		try:
			with open(path, 'rb') as file:
				file_bytes = file.read()
				result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				if 'trophies' in result and len(result['trophies']) > 0:
					for trophy in result['trophies']:
						if not 'id' in trophy:
							continue
						
						parsed_states[str(trophy['id']).zfill(3)] = {
							'unlocked': trophy['unlockstate'] == 'true' if 'unlockstate' in trophy else False,
							'unlock_time_utc': trophy['timestamp'] if 'timestamp' in trophy else None
						}
		except:
			pass

		return json.dumps(parsed_states)
	
	async def shadps4_check_dlc(self, dlcs_path: str, title_id: str, entitlement_label: str) -> bool:
		return os.path.isfile(dlcs_path + "/" + title_id + "/" + entitlement_label + "/sce_sys/param.sfo")


	async def vita3k_check_user_path(self, user_path: str) -> str | None:
		user_path = user_path + "/user.xml"
		if not os.path.isfile(user_path):
			return None

		with open(user_path, 'rb') as file:
			data = xmltodict.parse(file.read(), encoding='utf-8')
			if "user" in data and "@name" in data["user"]: # type: ignore
				return data["user"]["@name"] # type: ignore

		return None

	async def vita3k_get_trophy_dir_paths(self, rom_path: str) -> list[str]:
		if rom_path is None or rom_path == "":
			return []
			
		dir = rom_path + "/sce_sys/trophy"
		if not os.path.isdir(dir):
			return []

		return next(os.walk(dir))[1]

	async def vita3k_get_all_trophies_user(self, user_path: str, trophy_id: str, locale: str) -> str:
		result = {'trophies': []}

		path = user_path + "/trophy/conf/" + trophy_id + "/"
		if not os.path.isdir(path):
			return json.dumps(result)

		# Load info from TROPCONF.SFM
		if os.path.isfile(path + "TROPCONF.SFM"):
			try:
				with open(path + "TROPCONF.SFM", 'rb') as file:
					file_bytes = file.read()
					result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
			except:
				return json.dumps(result)

		# Try retrieving in order: the requested language, English or default
		if 'trophies' in result and len(result['trophies']) > 0:
			lang_result = {'trophies': []}
			if os.path.isfile(path + f'TROP_{locale}.SFM'):
				try:
					with open(path + f'TROP_{locale}.SFM', 'rb') as file:
						file_bytes = file.read()
						lang_result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				except:
					return json.dumps(result)
			elif locale != '01' and locale != '18' and (os.path.isfile(path + 'TROP_01.SFM') or os.path.isfile(path + 'TROP_18.SFM')):
				try:
					with open(path + f'TROP_{('01' if os.path.isfile(path + 'TROP_01.SFM') else '18')}.SFM', 'rb') as file:
						file_bytes = file.read()
						lang_result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				except:
					return json.dumps(result)
			elif os.path.isfile(path + 'TROP.SFM'):
				try:
					with open(path + 'TROP.SFM', 'rb') as file:
						file_bytes = file.read()
						lang_result = Plugin.playstation_get_all_trophies_file(self, file_bytes)
				except:
					return json.dumps(result)

			Plugin.playstation_merge_lang_result(self, result, lang_result)

		return json.dumps(result)

	async def vita3k_get_all_trophies_game(self, trp_path: str, locale: str) -> str:
		return await Plugin.rpcs3_get_all_trophies_game(self, trp_path, locale)

	def vita3k_get_icon_user(self, user_path: str, trophy_id: str, type: str, id: str) -> str:
		path = user_path + "/trophy/conf/" + trophy_id + "/" + type + id + ".PNG"
		if not os.path.isfile(path):
			return ''

		with open(path, "rb") as image_file:
			encoded_string = base64.b64encode(image_file.read()).decode('utf-8')
			return "data:image/png;base64," + encoded_string

	async def vita3k_get_trophy_icon_user(self, user_path: str, trophy_id: str, id: str) -> str:
		return Plugin.vita3k_get_icon_user(self, user_path, trophy_id, 'TROP', id)

	async def vita3k_get_trophy_icon_game(self, trp_path: str, id: str) -> str:
		return Plugin.playstation_get_icon_game(self, trp_path, 'TROP', id)

	async def vita3k_get_group_icon_user(self, user_path: str, trophy_id: str, id: str) -> str:
		return Plugin.vita3k_get_icon_user(self, user_path, trophy_id, 'GR', id)

	async def vita3k_get_group_icon_game(self, trp_path: str, id: str) -> str:
		return Plugin.playstation_get_icon_game(self, trp_path, 'GR', id)

	# REF: https://github.com/gunCannoli/steam-cartridges/blob/523b950cb630d150127a8aafde63f027facd6d1a/backend/vita3k_trophies.lua#L10-L12
	async def vita3k_get_all_trophies_status(self, user_path: str, trophy_id: str) -> str:
		parsed_states = {}

		path = user_path + "/trophy/data/" + trophy_id + "/TROPUSR.DAT"
		if not os.path.isfile(path):
			return json.dumps(parsed_states)

		data = None
		with open(path, 'rb') as file:
			data = file.read()

		if data is None or len(data) != PSVITA_TROPUSR_FILE_SIZE:
			raise ValueError("file is shorter")

		magic = data[0:4]
		if magic != PSVITA_TROPUSR_MAGIC:
			raise ValueError("unexpected file magic " + magic.hex())

		trophies_count = struct.unpack_from("<I", data, 40)[0]
		if trophies_count > PSVITA_MAX_TROPHIES:
			raise ValueError("trophy count out of range")

		for trophy_index in range(trophies_count):
			trophy_mask = struct.unpack_from("<I", data, 4 + (math.floor(trophy_index) * 4))[0]
			if trophy_mask != 0 and trophy_mask & (2 ^ (trophy_index % 32)):
				timestamp2 = struct.unpack_from("<Q", data, 112 + (trophy_index * 8))[0]

				parsed_states[str(trophy_index).zfill(3)] = {
					'unlocked': True,
					'unlock_time_utc': timestamp2
				}
			else:
				parsed_states[str(trophy_index).zfill(3)] = {
					'unlocked': False,
					'unlock_time_utc': None
				}

		return json.dumps(parsed_states)

	async def vita3k_check_dlc(self, ux0_path: str, title_id: str, entitlement_label: str) -> bool:
		return os.path.isfile(ux0_path + "/addcont/" + title_id + "/" + entitlement_label + "/sce_sys/param.sfo")


	# Inspired by https://github.com/valters-tomsons/PS2-Game-Title-Finder/tree/master
	# Retrieves .iso and .bin
	async def pcsx2_get_titleid(self, rom_path: str) -> str | None:
		if not os.path.isfile(rom_path):
			return None

		if rom_path.endswith(".iso"):
			ps2_regions = [
				'ES',
				'US',
				'PS',
				'PM'
			]
			ps2_licenses = [
				'SL',
				'SC'
			]
			with open(rom_path, 'rb') as file:
				iso = pycdlib.PyCdlib()
				iso.open_fp(file)
				for child in iso.list_children(iso_path='/'):
					if child is None:
						continue
					if child.is_file():
						name = child.file_identifier().decode('utf-8')
						for lic in ps2_licenses:
							for reg in ps2_regions:
								if name.startswith(lic + reg):
									return name.split(";", 2)[0].replace('_', '').replace('.', '')
		elif rom_path.endswith(".bin"):
			with open(rom_path, 'r+') as file:
				mm = mmap.mmap(file.fileno(), 0, prot=mmap.PROT_READ)
				match = re.search(b"BOOT2 = cdrom0:", mm)
				if match is not None:
					return mm[match.end()+1:match.end()+12].decode('ascii').replace('_', '').replace('.', '')
		
		return None

	async def dolphin_get_id6(self, rom_path: str) -> str | None:
		if not os.path.isfile(rom_path):
			return None

		cmd = [
			os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "wit"),
			"id6",
			rom_path
		]
		result = subprocess.run(
			cmd,
			capture_output=True,
			text=True,
			check=True
		)

		return result.stdout.strip()

	async def cemu_get_gameserial(self, rom_path: str) -> str | None:
		if not os.path.isfile(rom_path):
			return None

		# If the rom is WUD it's already unencrypted,
		# otherwise we need to use our tool
		# The game serial is in the first 10 bytes
		if(rom_path.endswith('.wud')):
			with open(rom_path, 'rb') as file:
				return file.read(10).decode('ascii')
		elif(rom_path.endswith('.wux')):
			# This is a modified version of WudCompress.exe which only reads and decompresses the first 10 bytes instead of the whole file,
			# just to read the game serial
			cmd = [
				os.path.join(decky.HOME, ".local/share/Steam/steamapps/common/Proton - Experimental/files/bin/wine"),
				os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "WudCompress.exe"),
				rom_path
			]
			result = subprocess.run(
				cmd,
				capture_output=True,
				text=True,
				check=True
			)

			return result.stdout.strip()

	async def ryujinx_check_prod_keys(self) -> bool:
		if os.path.isfile(os.path.join(decky.HOME, "Emulation/bios/ryujinx/keys/prod.keys")):
			cmd = [
				'ln',
				'-sf',
				os.path.join(decky.HOME, "Emulation/bios/ryujinx/keys/prod.keys"),
				os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "NX.Game.Info", "prod.keys")
			]
			subprocess.run(
				cmd,
				check=True
			)

			return True
		else:
			return False
	
	async def ryujinx_get_titleid(self, rom_path: str) -> str | None:
		if not os.path.isfile(rom_path):
			return None

		# Setting working dir to find for prod.keys
		cmd = [
			os.path.join(decky.HOME, ".local/share/Steam/steamapps/common/Proton - Experimental/files/bin/wine"),
			"./nxgameinfo_cli.exe",
			rom_path
		]
		result = subprocess.run(
			cmd,
			cwd=os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "NX.Game.Info"),
			capture_output=True,
			text=True,
			check=True,
			encoding='iso-8859-1'
		)

		lines = result.stdout.strip().split('\n')
		for line in lines:
			if 'Title ID:' in line and not 'Base Title ID:' in line:
				return line.split('Title ID:')[1].strip().upper()

		return None


	async def xenia_check_user_path(self, user_path: str) -> bool:
		return os.path.isfile(user_path + "/Account")

	async def xenia_try_autodetect_user_path(self) -> str | None:
		base_path = "/home/deck/Emulation/roms/xbox360/content"
		if not os.path.isdir(base_path):
			return None

		# We can have either 1 or 2 children where 1 can be all zeroes
		children = next(os.walk(base_path))[1]
		if len(children) != 1 and len(children) != 2:
			return None

		# Check that at least one child is not all zeroes
		for child in children:
			for char in child:
				if char != '0':
					base_path = base_path + "/" + child + "/FFFE07D1/00010000/" + child
					if await Plugin.xenia_check_user_path(self, base_path):
						return base_path
					else:
						return None

		return None


	# https://github.com/Xriuk/Emuchievements/blob/f35826e78c095c843597a228859d2a1e5fa2dbc1/src/py/main.py#L453-L552
	def xenia_get_defaultxex(self, iso_path: str) -> bytes | None:
		with open(iso_path, "rb") as f:
			# https://github.com/xenia-manager/xenia-manager/blob/7704851bec096371e18d1394ed98f166469193db/source/XeniaManager.Core/Models/Files/Iso/IsoSectorReader.cs#L29
			header_offset = None
			base_sector = None
			root_sector = None
			root_size = None
			sectors = [
				BASE_SECTOR,	# XDKI
				0x30620, 		# XGD1
				0x4120,			# XGD3
				0x1FB40,		# XGD2
			]
			for sector in sectors:
				try:
					header_offset = sector * SECTOR_SIZE

					# Read root directory sector and size from GDFX header
					f.seek(header_offset)
					magic, root_sector, root_size = struct.unpack("<20sII", f.read(28))
					if magic == GDFX_MAGIC:
						base_sector = sector - BASE_SECTOR
						break

					f.seek(header_offset + SECTOR_SIZE - 20)
					tailMagic = struct.unpack("<20s", f.read(20))
					if tailMagic == GDFX_MAGIC:
						base_sector = sector - BASE_SECTOR
						break

					header_offset = None

				except:
					continue
			if header_offset is None:
				raise ValueError("Not a valid Xbox 360 GDFX ISO image.")

			# Parse directory entries looking for default.xex
			f.seek((base_sector + root_sector) * SECTOR_SIZE) # type: ignore
			dir_data = f.read(root_size)
			
			pos = 0
			while pos < len(dir_data):
				# Read entry header
				if pos + 14 > len(dir_data):
					break

				_, _, sector, size, _, name_len = struct.unpack("<HHIIBB", dir_data[pos:pos+14])
				if name_len == 0:
					break
					
				name = dir_data[pos+14 : pos+14+name_len].decode("ascii", errors="ignore")
				
				if name.lower() == "default.xex":
					f.seek((base_sector + sector) * SECTOR_SIZE) # type: ignore
					return f.read(size)
				
				# Entry size padded to 4-byte boundary
				entry_size = (14 + name_len + 3) & ~3
				pos += entry_size
		
		return None

	# headers_predicate receives (xex_bytes, key, value) and if returns not None it will be the returned result
	def xenia_parse_xex(self, xex_bytes: bytes, headers_predicate):
		if len(xex_bytes) < 24 or xex_bytes[:4] != b"XEX2":
			raise ValueError("Not a valid XEX2 file.")

		# Read optional header count (Big-Endian)
		opt_header_count = struct.unpack(">I", xex_bytes[20:24])[0]
		
		pos = 24
		for _ in range(opt_header_count):
			if pos + 8 > len(xex_bytes):
				break
				
			key, value = struct.unpack(">II", xex_bytes[pos:pos+8])
			pos += 8

			result = headers_predicate(xex_bytes, key, value)
			if not result is None:
				return result
			
		return None
	
	async def xenia_get_titleid(self, iso_path: str) -> str | None:
		def titleid_filter(xex_bytes, key, value):
			# 0x00040006 = Execution ID, 06 x 4 = 24 bytes
			if key == 0x00040006:
				# Value stores the absolute offset to the execution info block
				# Title ID is located 12 bytes into Execution Info (4 bytes long)
				title_id_bytes = xex_bytes[value + 12 : value + 16]
				return title_id_bytes.hex().upper()
			else:
				return None

		xex_bytes = Plugin.xenia_get_defaultxex(self, iso_path)
		if xex_bytes is None:
			return None
		return Plugin.xenia_parse_xex(self, xex_bytes, titleid_filter)

	# entry_namespace:
	# 1 Metadata (check id = 1480672072 / XACH)
	# 2 Image
	# 3 String Tables (localization)
	def xenia_get_spaxdbf_iso(self, iso_path: str, title_id: str) -> bytes | None:
		xex_bytes = Plugin.xenia_get_defaultxex(self, iso_path)
		if xex_bytes is None:
			return None

		# Save default.xex to a temporary file for xextool to read
		temp_xex_path = os.path.join("/tmp", f"{title_id}.xex")
		with open(temp_xex_path, "wb") as temp_xex_file:
			temp_xex_file.write(xex_bytes)

		spa_bytes = Plugin.xenia_get_spaxdbf_file(self, temp_xex_path, title_id)

		# Remove default.xex
		os.remove(temp_xex_path)

		return spa_bytes

	def xenia_get_spaxdbf_file(self, default_xex: str, title_id: str) -> bytes | None:
		if not os.path.isfile(default_xex):
			return None

		# Run xextool with Wine to dump the resources
		temp_res_path = os.path.join("/tmp", f"{title_id}_spa")
		shutil.rmtree(temp_res_path, ignore_errors=True)
		cmd = [
			os.path.join(decky.HOME, ".local/share/Steam/steamapps/common/Proton - Experimental/files/bin/wine"),
			os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "XexTool.exe"),
			"-d", temp_res_path,
			default_xex
		]
		subprocess.run(cmd)

		# Check if we have a file in the resource directory
		temp_spa_path = os.path.join(temp_res_path, title_id)
		if not os.path.isfile(temp_spa_path):
			shutil.rmtree(temp_res_path, ignore_errors=True)
			return None

		# Read the SPA file and return its bytes
		with open(temp_spa_path, "rb") as spa_file:
			spa_bytes = spa_file.read()
			shutil.rmtree(temp_res_path, ignore_errors=True)

			return spa_bytes

	def xenia_get_spaxdbf_patch(self, default_xex: str, default_xexp: str, title_id: str) -> bytes | None:
		# Run xextool with Wine to patch the xexp file into the xex file
		temp_xex_path = os.path.join("/tmp", f"{title_id}.xex")
		os.remove(temp_xex_path)
		cmd = [
			os.path.join(decky.HOME, ".local/share/Steam/steamapps/common/Proton - Experimental/files/bin/wine"),
			os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "XexTool.exe"),
			"-p", default_xexp,
			"-o", temp_xex_path,
			default_xex
		]
		subprocess.run(cmd)

		spa_bytes = Plugin.xenia_get_spaxdbf_file(self, temp_xex_path, title_id)

		# Remove default.xex
		os.remove(temp_xex_path)

		return spa_bytes

	# entry_predicate receives (xdbf_bytes, entry_namespace, entry_id, entry_offset, entry_size) and if returns not None it will be added to the returned result list
	# entry_offset: offset by start_pos
	def xenia_parse_xdbf_all(self, xdbf_bytes: bytes, entry_predicate):
		if len(xdbf_bytes) < 4 or xdbf_bytes[:4] != b"XDBF":
			raise ValueError("Not a valid XDBF file.")
		
		entry_max, _, free_max, _ = struct.unpack(">IIII", xdbf_bytes[8:24])
		entries_offset = 24

		# https://free60.org/System-Software/Formats/XDBF/#entry-data-offset
		start_pos = (entry_max * 18) + (free_max * 8) + 24

		result_list = []

		for _ in range(entry_max):
			entry_namespace, entry_id, entry_offset, entry_size = struct.unpack(">HQII", xdbf_bytes[entries_offset:entries_offset+18])
			entries_offset += 18

			result = entry_predicate(xdbf_bytes, entry_namespace, entry_id, entry_offset + start_pos, entry_size)
			if not result is None:
				result_list.append(result)

		return result_list	

	def xenia_parse_xdbf(self, xdbf_bytes: bytes, entry_predicate):
		result = Plugin.xenia_parse_xdbf_all(self, xdbf_bytes, entry_predicate)
		if len(result) > 0:
			return result[0]
		else:
			return None

	def xenia_get_localization(self, xdbf_bytes: bytes, locale: int) -> Dict[int, str] | None:
		def xstr_predicate(xdbf_bytes, ns, id, offset, size):
			if ns == 3 and id == locale:
				return xdbf_bytes[offset:offset + size]
			else:
				return None

		localization = {}

		xstr_bytes = Plugin.xenia_parse_xdbf(self, xdbf_bytes, xstr_predicate)
		if xstr_bytes is None or len(xstr_bytes) < 4 or xstr_bytes[:4] != b"XSTR":
			return None

		string_count = struct.unpack(">H", xstr_bytes[12:14])[0]
		string_offset = 14
		for _ in range(string_count):
			id, length = struct.unpack(">HH", xstr_bytes[string_offset:string_offset+4])
			localization[id] = xstr_bytes[string_offset+4:string_offset+4+length].decode("utf-8", errors="ignore")
			string_offset += 4 + length

		if len(localization) <= 0:
			return None
		else:
			return localization

	def xenia_parse_achievement_flags(self, flags: int):
		# Flags:
		# https://free60.org/System-Software/Formats/GPD/#flags
		# 0000 0000 000: Unknown
		# 0: Edited (1048576)
		# 00: Unknown
		# 0: Achievement earned (131072)
		# 0: Achievement earned online (65536)
		# 0000 0000 0000: Unknown
		# 0: Show unachieved (opposite of secret)
		# 000: Achievement type (1: Completion, 2: Leveling, 3: Unlock, 4: Event, 5: Tournament, 6: Checkpoint, 7: Other)
		achievement_type = None
		match (flags & 7):
			case 1:
				achievement_type = "Completion"
			case 2:
				achievement_type = "Leveling"
			case 3:
				achievement_type = "Unlock"
			case 4:
				achievement_type = "Event"
			case 5:
				achievement_type = "Tournament"
			case 6:
				achievement_type = "Checkpoint"
			case 7:
				achievement_type = "Other"

		return {
			'type': achievement_type,
			'secret': (flags & 8) == 0,
			'earned_online': (flags & 65536) != 0,
			'earned': (flags & 131072) != 0,
			'edited': (flags & 1048576) != 0
		}

	def xenia_get_all_achievements(self, xdbf_bytes: bytes, locale: int):
		def xach_predicate(xdbf_bytes, ns, id, offset, size):
			if ns == 1 and id == 1480672072:
				return xdbf_bytes[offset:offset + size]
			else:
				return None

		result = []
		
		# Retrieve achievements
		xach_bytes = Plugin.xenia_parse_xdbf(self, xdbf_bytes, xach_predicate)
		if xach_bytes is None or len(xach_bytes) < 4 or xach_bytes[:4] != b"XACH":
			return result

		# Retrieve localization, default to english
		localization_lang = Plugin.xenia_get_localization(self, xdbf_bytes, locale)
		localization_en = None
		if locale != 1:
			localization_en = Plugin.xenia_get_localization(self, xdbf_bytes, 1)
		
		if localization_lang is None and localization_en is None:
			return result

		# Populate achievements
		achievement_count = struct.unpack(">H", xach_bytes[12:14])[0]
		achievement_offset = 14
		for _ in range(achievement_count):
			id, name_id, description_achieved_id, description_unachieved_id, icon_id, gamerscore, _, flags = struct.unpack(">HHHHIHHI", xach_bytes[achievement_offset:achievement_offset+20])
			achievement_offset += 36

			result.append({
				'id': id,
				'name': localization_lang[name_id] if localization_lang and name_id in localization_lang else localization_en[name_id] if localization_en and name_id in localization_en else '',
				'description_achieved': localization_lang[description_achieved_id] if localization_lang and description_achieved_id in localization_lang else localization_en[description_achieved_id] if localization_en and description_achieved_id in localization_en else '',
				'description_unachieved': localization_lang[description_unachieved_id] if localization_lang and description_unachieved_id in localization_lang else localization_en[description_unachieved_id] if localization_en and description_unachieved_id in localization_en else '',
				'icon_id': icon_id,
				'gamerscore': gamerscore,
				'flags': Plugin.xenia_parse_achievement_flags(self, flags)
			})

		return result

	async def xenia_get_all_achievements_game(self, iso_path: str, title_id: str, locale: int) -> str:
		xdbf_bytes = Plugin.xenia_get_spaxdbf_iso(self, iso_path, title_id)
		if xdbf_bytes is None:
			return json.dumps([])

		return json.dumps(Plugin.xenia_get_all_achievements(self, xdbf_bytes, locale))

	def xenia_get_image_xdbf(self, xdbf_bytes: bytes, icon_id: int) -> str:
		def image_predicate(xdbf_bytes, ns, id, offset, size):
			if ns == 2 and id == icon_id:
				return xdbf_bytes[offset:offset + size]
			else:
				return None

		if xdbf_bytes is None:
			return ''

		icon_bytes = Plugin.xenia_parse_xdbf(self, xdbf_bytes, image_predicate)
		if icon_bytes is None:
			return ''
		else:
			encoded_string = base64.b64encode(icon_bytes).decode('utf-8')
			return "data:image/png;base64," + encoded_string

	async def xenia_get_achievement_icon_user(self, user_path: str, title_id: str, icon_id: int) -> str:		
		return Plugin.xenia_get_image_xdbf(self, Plugin.xenia_get_game_gpdxbdf(self, user_path, title_id), icon_id) # type: ignore

	async def xenia_get_achievement_icon_game(self, iso_path: str, title_id: str, icon_id: int) -> str:
		return Plugin.xenia_get_image_xdbf(self,  Plugin.xenia_get_spaxdbf_iso(self, iso_path, title_id), icon_id) # type: ignore

	# entry_namespace:
	# 1 Achievement
	# 2 Image
	# 3 Setting
	# 4 Title
	# 5 String
	# 6 Achievement Security (created by GFWL for offline unlocked achievements?)
	#   Avatar Award (360 only, this is only stored with in the PEC)
	def xenia_get_game_gpdxbdf(self, user_path: str, title_id: str) -> bytes | None:
		path = user_path + "/" + title_id + ".gpd"
		if not os.path.isfile(path):
			return None
		else:
			with open(path, "rb") as gpd_file:
				return gpd_file.read()

	# Also doubles as xenia_get_all_achievements_user(?)
	async def xenia_get_all_achievements_status(self, user_path: str, title_id: str) -> str:
		def achievements_predicate(xdbf_bytes, ns, id, offset, size):
			# https://github.com/justin-delano/PlayniteAchievements/blob/f778a5a6d673b9cb766bc83c0074f9d8bd0c1761/source/Providers/Xenia/GPDResolver.cs#L124-L127
			if ns == 1 and size >= 28:
				id, icon_id, gamerscore, flags, unlock_time = struct.unpack(">IIIIQ", xdbf_bytes[offset+4:offset+4+24])
				
				start = offset + 4 + 24
				end = start
				while xdbf_bytes[end:end+2] != b'\x00\x00' and end < offset + size:
					end += 2
				name = xdbf_bytes[start:end].decode('utf-16-be')

				start = end + 2
				end = start
				while xdbf_bytes[end:end+2] != b'\x00\x00' and end < offset + size:
					end += 2
				description_achieved = xdbf_bytes[start:end].decode('utf-16-be')

				start = end + 2
				end = start
				while xdbf_bytes[end:end+2] != b'\x00\x00' and end < offset + size:
					end += 2
				description_unachieved = xdbf_bytes[start:end].decode('utf-16-be')

				return {
					'id': id,
					'name': name,
					'description_achieved': description_achieved,
					'description_unachieved': description_unachieved,
					'icon_id': icon_id,
					'gamerscore': gamerscore,
					'flags': Plugin.xenia_parse_achievement_flags(self, flags),

					'unlock_time': unlock_time
				}
			else:
				return None
		
		parsed_states = {}
		
		xdbf_bytes = Plugin.xenia_get_game_gpdxbdf(self, user_path, title_id)
		if xdbf_bytes is None:
			return json.dumps(parsed_states)

		# Retrieve achievements data
		achievements = Plugin.xenia_parse_xdbf_all(self, xdbf_bytes, achievements_predicate)
		if len(achievements) > 0:
			for achievement in achievements:
				if 'id' in achievement:
					parsed_states[str(achievement['id'])] = achievement
		
		return json.dumps(parsed_states)

	def xenia_get_dlcs(self, user_path: str, title_id: str) -> list[str]:
		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/00000002"
		if not os.path.isdir(base_path):
			return []

		return next(os.walk(base_path))[1]

	def xenia_get_title_updates(self, user_path: str, title_id: str) -> list[str]:
		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/000B0000"
		if not os.path.isdir(base_path):
			return []

		return next(os.walk(base_path))[1]

	async def xenia_get_all_achievements_dlcs_title_updates(self, user_path: str, iso_path: str, title_id: str, locale: int) -> str:
		result = {
			'achievements': [],
			'achievements_en': [],
			'has_dlc': False,
			'has_tu': False
		}

		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/00000002/"
		dlcs = Plugin.xenia_get_dlcs(self, user_path, title_id)
		for dlc in dlcs:
			path = base_path + dlc + "/spa.bin"		
			if os.path.isfile(path):
				xdbf_bytes = None
				with open(path, "rb") as spa_file:
					xdbf_bytes = spa_file.read()
				if not xdbf_bytes is None:
					achievements = Plugin.xenia_get_all_achievements(self, xdbf_bytes, locale)
					if len(achievements) > 0:
						result['has_dlc'] = True
						if len(achievements) > len(result['achievements']):
							result['achievements'] = achievements
							if locale != 1:
								result['achievements_en'] = Plugin.xenia_get_all_achievements(self, xdbf_bytes, 1)

		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/000B0000/"
		title_updates = Plugin.xenia_get_title_updates(self, user_path, title_id)
		if len(title_updates) > 0:
			xex_bytes = Plugin.xenia_get_defaultxex(self, iso_path)
			if not xex_bytes is None:
				# Save default.xex to a temporary file for xextool to read
				temp_xex_path = os.path.join("/tmp", f"{title_id}.xex")
				with open(temp_xex_path, "wb") as temp_xex_file:
					temp_xex_file.write(xex_bytes)

				for tu in title_updates:
					path = base_path + tu + "/default.xexp"
					if os.path.isfile(path):
						xdbf_bytes = Plugin.xenia_get_spaxdbf_patch(self, temp_xex_path, path, title_id)
						if not xdbf_bytes is None:
							achievements = Plugin.xenia_get_all_achievements(self, xdbf_bytes, locale)
							if len(achievements) > 0:
								result['has_tu'] = True
								if len(achievements) > len(result['achievements']):
									result['achievements'] = achievements
									if locale != 1:
										result['achievements_en'] = Plugin.xenia_get_all_achievements(self, xdbf_bytes, 1)

		return json.dumps(result)

	xenia = {} # title_id: { icon_id: base 64 url }

	async def xenia_cache_achievement_icons(self, user_path: str, iso_path: str, title_id: str) -> None:
		max = 0

		Plugin.xenia[title_id] = {}

		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/00000002/"
		dlcs = Plugin.xenia_get_dlcs(self, user_path, title_id)
		for dlc in dlcs:
			path = base_path + dlc + "/spa.bin"
			if os.path.isfile(path):
				xdbf_bytes = None
				with open(path, "rb") as spa_file:
					xdbf_bytes = spa_file.read()
				if not xdbf_bytes is None:
					achievements = Plugin.xenia_get_all_achievements(self, xdbf_bytes, 1)
					if len(achievements) > max:
						for i in range(max, len(achievements)):
							icon_id = achievements[i]['icon_id']
							if not icon_id is None:
								Plugin.xenia[title_id][icon_id] = Plugin.xenia_get_image_xdbf(self, xdbf_bytes, icon_id)

						max = len(achievements)

		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/000B0000/"
		title_updates = Plugin.xenia_get_title_updates(self, user_path, title_id)
		if len(title_updates) > 0:
			xex_bytes = Plugin.xenia_get_defaultxex(self, iso_path)
			if not xex_bytes is None:
				# Save default.xex to a temporary file for xextool to read
				temp_xex_path = os.path.join("/tmp", f"{title_id}.xex")
				with open(temp_xex_path, "wb") as temp_xex_file:
					temp_xex_file.write(xex_bytes)

				for tu in title_updates:
					path = base_path + tu + "/default.xexp"
					if os.path.isfile(path):
						xdbf_bytes = Plugin.xenia_get_spaxdbf_patch(self, temp_xex_path, path, title_id)
						if not xdbf_bytes is None:
							achievements = Plugin.xenia_get_all_achievements(self, xdbf_bytes, 1)
							if len(achievements) > max:
								for i in range(max, len(achievements)):
									icon_id = achievements[i]['icon_id']
									if not icon_id is None:
										Plugin.xenia[title_id][icon_id] = Plugin.xenia_get_image_xdbf(self, xdbf_bytes, icon_id)

								max = len(achievements)

	async def xenia_get_achievement_icon_cache(self, title_id: str, icon_id: int) -> str:
		if title_id in Plugin.xenia and icon_id in Plugin.xenia[title_id]:
			return Plugin.xenia[title_id][icon_id]
		else:
			return ''

	async def xenia_clear_achievement_icons(self, title_id: str) -> None:
		if title_id in Plugin.xenia:
			del Plugin.xenia[title_id]

	def xenia_get_header_names(self, base_path: str, ids: list[str]) -> list[str]:
		result = []

		for id in ids:
			path = base_path + id + ".header"		
			if os.path.isfile(path): 
				with open(path, "rb") as header_file:
					header_bytes = header_file.read()

					# The name starts at offset 8 and is a 2-byte null-terminated string
					start = 8
					end = start
					while header_bytes[end:end+2] != b'\x00\x00' and end < len(header_bytes):
						end += 2
					name = header_bytes[start:end].decode('utf-16-be')
					result.append(name)

		return result

	async def xenia_get_dlcs_owned_names(self, user_path: str, title_id: str) -> list[str]:
		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/Headers/00000002/"
		dlcs = Plugin.xenia_get_dlcs(self, user_path, title_id)

		return Plugin.xenia_get_header_names(self, base_path, dlcs)

	async def xenia_get_title_updates_owned_names(self, user_path: str, title_id: str) -> list[str]:
		base_path = user_path.split('/content/')[0] + "/content/0000000000000000/" + title_id + "/Headers/000B0000/"
		title_updates = Plugin.xenia_get_title_updates(self, user_path, title_id)

		return Plugin.xenia_get_header_names(self, base_path, title_updates)

	async def xenia_get_banner_icon(self, product_id: str) -> str:
		return await Plugin.get_base64_png(self, f'http://download.xbox.com/content/images/{product_id}/banner.png')


	gametdb = {} # filename: { id: { game } }

	async def gametdb_get_db(self, url: str) -> None:
		# Support WaybackMachine
		if 'https://www.gametdb.com/' not in url or not url.endswith('.zip'):
			return

		result = {}

		timeout_backup = socket.getdefaulttimeout()
		filename = url.split('/')[-1] # aaatdb.zip
		ssl_backup = ssl._create_default_https_context

		try:
			socket.setdefaulttimeout(30)
			ssl._create_default_https_context = get_ssl_context

			temp_filename = urllib.request.urlretrieve(url)[0]

			with zipfile.ZipFile(temp_filename, 'r') as zip_ref:
				xml_bytes = zip_ref.read(filename.replace('.zip', '.xml'))
				datafile = xmltodict.parse(xml_bytes, encoding='utf-8', force_list=['locale', 'control'])['datafile'] # type: ignore
				for game in datafile['game']:
					if not 'id' in game:
						continue

					# Ignore "empty" entries
					if not 'developer' in game and not 'publisher' in game and not ('date' in game and '@year' in game['date'] and not (game['date']['@year'] is None) and game['date']['@year'] != "" and '@month' in game['date'] and not (game['date']['@month'] is None) and game['date']['@month'] != "" and '@day' in game['date'] and not (game['date']['@day'] is None) and game['date']['@day'] != "") and not 'locale' in game:
						continue

					locales = {}
					if 'locale' in game:
						for locale in game['locale']:
							if not '@lang' in locale:
								continue

							locales[locale['@lang']] = {
								'title': locale['title'].strip() if 'title' in locale and not (locale['title'] is None) and locale['title'] != "" else None,
								'synopsis': locale['synopsis'].strip() if 'synopsis' in locale and not (locale['synopsis'] is None) and locale['synopsis'] != "" else None
							}
						
					controls = []
					if 'input' in game and 'control' in game['input']:
						for control in game['input']['control']:
							if '@type' in control:
								controls.append({
									'type': control['@type'].strip(),
									'required': control['@required'].strip() == 'true' if '@required' in control else None
								})

					result[game['id'].strip()] = {
						'id': game['id'].strip(),
						'name': game['@name'].strip(),
						'developer': game['developer'] if 'developer' in game else None,
						'publisher': game['publisher'] if 'publisher' in game else None,
						'date': game['date']['@year'].strip() + "-" + game['date']['@month'].strip().rjust(2, '0') + "-" + game['date']['@day'].strip().rjust(2, '0') if 'date' in game and '@year' in game['date'] and not (game['date']['@year'] is None) and game['date']['@year'] != "" and '@month' in game['date'] and not (game['date']['@month'] is None) and game['date']['@month'] != "" and '@day' in game['date'] and not (game['date']['@day'] is None) and game['date']['@day'] != "" else None,
						'locales': locales if len(locales) > 0 else None,
						'wi-fi-players': int(game['wi-fi']['@players']) if 'wi-fi' in game and '@players' in game['wi-fi'] and game['wi-fi']['@players'] != '' else None,
						'local-players': int(game['input']['@players']) if 'input' in game and '@players' in game['input'] and game['input']['@players'] != '' else None,
						'controls': controls if len(controls) > 0 else None
					}

			Plugin.gametdb[filename] = result
		finally:
			ssl._create_default_https_context = ssl_backup
			socket.setdefaulttimeout(timeout_backup)

	async def gametdb_get_entry(self, url: str, id: str) -> str | None:
		filename = url.split('/')[-1] # aaatdb.zip
		if not filename in Plugin.gametdb or not id in Plugin.gametdb[filename]:
			return None
		else:
			return json.dumps(Plugin.gametdb[filename][id])


	titledb = {} # language: { id: { game } }

	async def titledb_get_language(self, language: str) -> None:
		if language in Plugin.titledb:
			return

		result = {}

		url = "https://raw.githubusercontent.com/blawar/titledb/refs/heads/master/" + language + ".json"
			
		ssl_backup = ssl._create_default_https_context

		try:
			ssl._create_default_https_context = get_ssl_context

			temp_filename = urllib.request.urlretrieve(url)[0]

			with open(temp_filename, "r", encoding="utf-8") as f:
				data = json.load(f)
				for entry in data:
					if not "id" in data[entry]:
						continue
						
					result[data[entry]["id"]] = {
						"id": data[entry]["id"],
						"name": data[entry]["name"],
						"description": data[entry]["description"] if "description" in data[entry] and data[entry]["description"] != "" else None,
						"intro": data[entry]["intro"] if "intro" in data[entry] and data[entry]["intro"] != "" else None,
						"developer": data[entry]["developer"] if "developer" in data[entry] and data[entry]["developer"] != "" else None,
						"publisher": data[entry]["publisher"] if "publisher" in data[entry] and data[entry]["publisher"] != "" else None,
						"releaseDate": data[entry]["releaseDate"] if "releaseDate" in data[entry] else None,
						"numberOfPlayers": data[entry]["numberOfPlayers"] if "numberOfPlayers" in data[entry] else None,
						"size": data[entry]["size"] if "size" in data[entry] else None
					}
		except Exception as e:
			raise Exception(repr(e))
		finally:
			ssl._create_default_https_context = ssl_backup

		Plugin.titledb[language] = result

	async def titledb_get_entry(self, language: str, id: str) -> str | None:
		if not language in Plugin.titledb or not id in Plugin.titledb[language]:
			return None
		else:
			return json.dumps(Plugin.titledb[language][id])


	async def hash(self, path: str) -> str | None:
		logger.debug(f"Hashing ROM: {path}")
		try:
			# Fix PyInstaller Library Issue as Per: https://github.com/xXJSONDeruloXx/Decky-Framegen/
			clean_env = os.environ.copy()
			clean_env["LD_LIBRARY_PATH"] = ""

			hash_bin = os.path.join(decky.DECKY_PLUGIN_DIR, "py_modules", "bin", "hash")

			cmd = [hash_bin, path]

			result = subprocess.run(
				cmd,
				env=clean_env,
				capture_output=True,
				text=True,
				check=True
			)
			hash_result = result.stdout.strip()
			logger.debug(f"Hash result for {path}: {hash_result}")
			return hash_result
		except subprocess.CalledProcessError as e:
			logger.error(f"Error hashing ROM {path}: exit {e.returncode}, stderr: {e.stderr.strip()}")
		except Exception as e:
			logger.error(f"Error hashing ROM {path}: {e}")
			raise

		return None

	def util_remove_c_drive_from_path(self, path: str) -> str:
		if path.startswith("C:/") or path.startswith("C:\\"):
			return path[3:]
		else:
			return path

	async def _main(self) -> None:
		decky.logger.info("Starting MetaDeck")
		
		# NSL
		nsl_prefix: Path | None = None

		if (Path(decky.DECKY_USER_HOME) / ".local" / "share" / "Steam" / "steamapps" / "compatdata" / "NonSteamLaunchers").exists():
			nsl_prefix = Path(decky.DECKY_USER_HOME) / ".local" / "share" / "Steam" / "steamapps" / "compatdata" / "NonSteamLaunchers" / "pfx" / "drive_c"
		elif (Path(decky.DECKY_USER_HOME) / ".local" / "share" / "Steam" / "steamapps" / "compatdata" / "EpicGamesLauncher").exists():
			nsl_prefix = Path(decky.DECKY_USER_HOME) / ".local" / "share" / "Steam" / "steamapps" / "compatdata" / "EpicGamesLauncher" / "pfx" / "drive_c"

		if nsl_prefix is not None:
			egs_data = nsl_prefix / "ProgramData" / "Epic" / "EpicGamesLauncher" / "Data" / "Manifests"
			gog_db = nsl_prefix / "ProgramData" / "GOG.com" / "Galaxy" / "storage" / "galaxy-2.0.db"
			if egs_data.exists():
				Plugin.egs_nsl = {}
				for item in os.listdir(egs_data):
					if item.endswith(".item"):
						with open(egs_data / item) as f:
							item_data: dict = json.load(f)
						app_name: str = item_data["AppName"]
						Plugin.egs_nsl[app_name] = {}
						namespace: str = item_data["CatalogNamespace"]
						install_path: str = (nsl_prefix / Path(
							Plugin.util_remove_c_drive_from_path(self, item_data["InstallLocation"]).replace("\\", "/"))).as_posix()
						install_size: int = item_data["InstallSize"]
						install_date: int = await Plugin.file_date(self, install_path)
						Plugin.egs_nsl[app_name]["namespace"] = namespace
						Plugin.egs_nsl[app_name]["install_size"] = install_size
						Plugin.egs_nsl[app_name]["install_date"] = install_date
						Plugin.egs_nsl[app_name]["install_path"] = install_path

			if gog_db.exists():
				Plugin.gog_nsl = {}
				connection = sqlite3.connect(gog_db)
				cursor = connection.cursor()
				cursor.execute("SELECT productId, installationPath FROM InstalledBaseProducts")
				entries = cursor.fetchall()
				connection.commit()
				connection.close()
				id: int
				path: str
				for id, path in entries:
					Plugin.gog_nsl[id] = {}
					install_path = (nsl_prefix / Path(Plugin.util_remove_c_drive_from_path(self, path).replace("\\", "/"))).as_posix()
					install_size = await Plugin.directory_size(self, install_path)
					install_date = await Plugin.file_date(self, install_path)
					Plugin.gog_nsl[id]["install_size"] = install_size
					Plugin.gog_nsl[id]["install_data"] = install_date
					Plugin.gog_nsl[id]["install_path"] = install_path

		# Heroic
		legendary: Path | None = None
		gog: Path | None = None

		legendary_native = Path(decky.DECKY_USER_HOME) / ".config" / "heroic" / "legendaryConfig" / "legendary"
		legendary_flatpak = Path(decky.DECKY_USER_HOME) / ".var" / "app" / "com.heroicgameslauncher.hgl" / "config" / "heroic" / "legendaryConfig" / "legendary"
		gog_native = Path(decky.DECKY_USER_HOME) / ".config" / "heroic" / "gog_store"
		gog_flatpak = Path(decky.DECKY_USER_HOME) / ".var" / "app" / "com.heroicgameslauncher.hgl" / "config" / "heroic" / "gog_store"

		if (legendary_native / "installed.json").is_file():
			legendary = legendary_native
		elif (legendary_flatpak / "installed.json").is_file():
			legendary = legendary_flatpak

		if (gog_native / "installed.json").is_file():
			gog = gog_native
		elif (gog_flatpak / "installed.json").is_file():
			gog = gog_flatpak

		if legendary is not None:
			legendary_installed = legendary / "installed.json"
			legendary_metadata = legendary / "metadata"
			with open(legendary_installed) as f:
				legendary_data: dict = json.load(f)
			Plugin.egs_her = {}
			key: str
			value: dict
			for key, value in legendary_data.items():
				if os.path.exists(legendary_metadata / f"{key}.json"):
					with open(legendary_metadata / f"{key}.json") as f:
						metadata: dict = json.load(f)["metadata"]
					Plugin.egs_her[key] = {}
					namespace: str = metadata["namespace"]
					install_path: str = value["install_path"]
					install_size: int = value["install_size"]
					install_date: int = await Plugin.file_date(self, install_path)
					Plugin.egs_her[key]["namespace"] = namespace
					Plugin.egs_her[key]["install_size"] = install_size
					Plugin.egs_her[key]["install_date"] = install_date
					Plugin.egs_her[key]["install_path"] = install_path

		if gog is not None:
			gog_installed = gog / "installed.json"
			with open(gog_installed) as f:
				gog_data = json.load(f)["installed"]
			Plugin.gog_her = {}
			value: dict
			for value in gog_data:
				id: int = int(value["appName"])
				Plugin.gog_her[id] = {}
				install_path = value["install_path"]
				install_size = await Plugin.directory_size(self, install_path)
				install_date = await Plugin.file_date(self, install_path)
				Plugin.gog_her[id]["install_size"] = install_size
				Plugin.gog_her[id]["install_date"] = install_date
				Plugin.gog_her[id]["install_path"] = install_path

	async def _unload(self) -> None:
		decky.logger.info("Stopping MetaDeck")

	# await Plugin.commit(self)
	async def _migration(self):
		decky.migrate_settings(
			os.path.join(decky.DECKY_HOME, "settings", "metadeck.json"))
		if os.path.exists(os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "metadeck.json")):
			os.rename(os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "metadeck.json"),
					os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json"))