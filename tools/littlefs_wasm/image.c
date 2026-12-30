// A littlefs disk image in memory, for the browser installer.
// The geometry matches the LittleFS partition of the OpenTurbine firmware.
#include "lfs.h"

#define BLOCK 4096u
#define MAX_BLOCKS 464u              // The largest OpenTurbine partition: 0x1D0000 bytes.
#define MAX_FILE (1024u * 1024u)
#define CACHE 512u
#define EXPORT(name) __attribute__((export_name(#name)))

static uint8_t disk[BLOCK * MAX_BLOCKS] __attribute__((aligned(8)));
static uint8_t data[MAX_FILE] __attribute__((aligned(8)));
static char path[256];
static uint8_t read_cache[CACHE], prog_cache[CACHE], file_cache[CACHE], lookahead[128] __attribute__((aligned(8)));
static lfs_t lfs;
static lfs_dir_t dir;
static struct lfs_info info;

static int bd_read(const struct lfs_config *c, lfs_block_t block, lfs_off_t off, void *to, lfs_size_t size) {
  if (block >= c->block_count || off + size > BLOCK) return LFS_ERR_IO;
  memcpy(to, disk + block * BLOCK + off, size);
  return 0;
}
static int bd_prog(const struct lfs_config *c, lfs_block_t block, lfs_off_t off, const void *from, lfs_size_t size) {
  if (block >= c->block_count || off + size > BLOCK) return LFS_ERR_IO;
  memcpy(disk + block * BLOCK + off, from, size);
  return 0;
}
static int bd_erase(const struct lfs_config *c, lfs_block_t block) {
  if (block >= c->block_count) return LFS_ERR_IO;
  memset(disk + block * BLOCK, 0xff, BLOCK);
  return 0;
}
static int bd_sync(const struct lfs_config *c) { (void)c; return 0; }

static struct lfs_config config = {
  .read = bd_read, .prog = bd_prog, .erase = bd_erase, .sync = bd_sync,
  .read_size = 128, .prog_size = 128, .block_size = BLOCK, .block_cycles = 512,
  .cache_size = CACHE, .lookahead_size = sizeof lookahead,
  .read_buffer = read_cache, .prog_buffer = prog_cache, .lookahead_buffer = lookahead,
};
static const struct lfs_file_config file_config = { .buffer = file_cache };

EXPORT(disk) uint8_t *image_disk(void) { return disk; }
EXPORT(data) uint8_t *image_data(void) { return data; }
EXPORT(path) char *image_path(void) { return path; }
EXPORT(name) const char *image_name(void) { return info.name; }

EXPORT(mount) int image_mount(uint32_t blocks) {
  if (!blocks || blocks > MAX_BLOCKS) return LFS_ERR_INVAL;
  config.block_count = blocks;
  return lfs_mount(&lfs, &config);
}
// Only the tests need an empty image.
EXPORT(format) int image_format(uint32_t blocks) {
  if (!blocks || blocks > MAX_BLOCKS) return LFS_ERR_INVAL;
  config.block_count = blocks;
  config.name_max = 64;
  return lfs_format(&lfs, &config);
}
EXPORT(unmount) int image_unmount(void) { return lfs_unmount(&lfs); }
EXPORT(used) int image_used(void) { return lfs_fs_size(&lfs); }

EXPORT(open_dir) int image_open_dir(void) { return lfs_dir_open(&lfs, &dir, path); }
EXPORT(close_dir) int image_close_dir(void) { return lfs_dir_close(&lfs, &dir); }
// Returns 0 at the end, 1 for a file and 2 for a directory. name() has its name.
EXPORT(next) int image_next(void) {
  int result = lfs_dir_read(&lfs, &dir, &info);
  return result <= 0 ? result : info.type == LFS_TYPE_DIR ? 2 : 1;
}

EXPORT(read_file) int image_read_file(void) {
  lfs_file_t file;
  int result = lfs_file_opencfg(&lfs, &file, path, LFS_O_RDONLY, &file_config);
  if (result < 0) return result;
  int size = lfs_file_size(&lfs, &file);
  result = size < 0 ? size : (uint32_t)size > MAX_FILE ? LFS_ERR_FBIG : lfs_file_read(&lfs, &file, data, size);
  if (result >= 0 && result != size) result = LFS_ERR_IO;
  int closed = lfs_file_close(&lfs, &file);
  return result < 0 ? result : closed < 0 ? closed : result;
}
EXPORT(write_file) int image_write_file(uint32_t size) {
  if (size > MAX_FILE) return LFS_ERR_FBIG;
  lfs_file_t file;
  int result = lfs_file_opencfg(&lfs, &file, path, LFS_O_WRONLY | LFS_O_CREAT | LFS_O_TRUNC, &file_config);
  if (result < 0) return result;
  result = lfs_file_write(&lfs, &file, data, size);
  int closed = lfs_file_close(&lfs, &file);
  return result < 0 ? result : closed;
}
EXPORT(remove) int image_remove(void) { return lfs_remove(&lfs, path); }
EXPORT(make_dir) int image_make_dir(void) { return lfs_mkdir(&lfs, path); }
// The firmware keeps the modification time in attribute 't'.
EXPORT(get_time) int image_get_time(void) { return lfs_getattr(&lfs, path, 't', data, 8); }
EXPORT(set_time) int image_set_time(uint32_t size) { return lfs_setattr(&lfs, path, 't', data, size); }
