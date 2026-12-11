/* Discovery's JSON/pointer ABI with an explicitly released native GPU probe. */
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t condition = PTHREAD_COND_INITIALIZER;
static int released = 0;
static void (*entered)(void);
static unsigned freed = 0;

void fixture_on_entry(void (*callback)(void)) { entered = callback; }
void fixture_release(void) {
  pthread_mutex_lock(&mutex);
  released = 1;
  pthread_cond_broadcast(&condition);
  pthread_mutex_unlock(&mutex);
}
uint32_t fixture_freed(void) { return freed; }
static void park(void) {
  entered();
  pthread_mutex_lock(&mutex);
  while (!released) pthread_cond_wait(&condition, &mutex);
  pthread_mutex_unlock(&mutex);
}
char *check_gpu_available_in_lifecycle(uint64_t id) {
  if (id != 1) abort();
  park();
  return strdup("{\"success\":true,\"gpuAvailable\":false,\"error\":\"fixture has no GPU\"}");
}
uint64_t open_gpu_process_lifecycle(const char *executable) {
  if (!executable || !*executable) abort();
  return 1;
}
uint8_t close_gpu_lifecycle(uint64_t id) { return id == 1 ? 1 : 0; }
char *teardown_gpu_lifecycle(uint64_t id, uint32_t timeout) {
  (void)id; (void)timeout;
  return strdup("{\"success\":true,\"drained\":true}");
}
uint64_t discovery_gpu_child_memory_usage_bytes(void) { return 0; }
uint64_t discovery_memory_usage_bytes(void) { return 0; }
void cancel_analysis_memory_pressure(void) {}
char *check_gpu_available(void) { abort(); }
char *get_library_version(void) { return strdup("{\"success\":true,\"version\":\"fixture\"}"); }
static char *data_result(const char *symbol, const char *input) {
  const char *selected = getenv("NEAT_TEST_DISCOVERY_SYMBOL");
  if (selected && strcmp(selected, symbol) == 0) park();
  /* Read the input after release, exercising retained buffer ownership. */
  if (!input || input[0] != '{') abort();
  return strdup("{\"success\":true}");
}
char *record_discovery(const char *input) { return data_result("record_discovery", input); }
char *analyze_parallel(const char *input) { (void)input; return strdup("{\"success\":false,\"error\":\"fixture has no GPU\"}"); }
char *read_discovery_records_ffi(const char *input) { return data_result("read_discovery_records_ffi", input); }
char *merge_discovery_parquet(const char *input) { return data_result("merge_discovery_parquet", input); }
char *rank_focus_neurons(const char *input) { return data_result("rank_focus_neurons", input); }
void free_discovery_result(char *result) { free(result); freed++; }
