TOOLCHAIN ?= arm-none-eabi-
CUSTOM_COMPILER_OPTIONS ?=
PATCH_LOAD_ADDR ?= 0x80000000
IR_SET ?= auto
POLYEND_SDK_DIR := vendor/polyend-sdk
LOCAL_EFFECTS_ROOT := effects
AVAILABLE_EFFECT_DIRS := $(shell find $(LOCAL_EFFECTS_ROOT) -mindepth 2 -maxdepth 2 -type d | sort)
AVAILABLE_EFFECTS := $(sort $(notdir $(AVAILABLE_EFFECT_DIRS)))
EFFECT ?= $(firstword $(AVAILABLE_EFFECTS))
EFFECTS ?= $(EFFECT)
ifeq ($(origin EFFECTS),command line)
ALL_EFFECTS := $(EFFECTS)
else ifeq ($(origin EFFECT),command line)
ALL_EFFECTS := $(EFFECT)
else
ALL_EFFECTS := $(AVAILABLE_EFFECTS)
endif
PATCH_NAME ?= $(EFFECT)
MATCHING_EFFECT_DIRS := $(shell find $(LOCAL_EFFECTS_ROOT) -mindepth 2 -maxdepth 2 -type d -name "$(EFFECT)" | sort)
EFFECT_DIR := $(firstword $(MATCHING_EFFECT_DIRS))

ifeq ($(strip $(AVAILABLE_EFFECTS)),)
$(error No effects found under effects/<group>/)
endif

ifeq ($(words $(MATCHING_EFFECT_DIRS)),0)
$(error Unknown EFFECT '$(EFFECT)'. Available effects: $(AVAILABLE_EFFECTS))
endif

ifneq ($(words $(MATCHING_EFFECT_DIRS)),1)
$(error EFFECT '$(EFFECT)' is ambiguous. Matching directories: $(MATCHING_EFFECT_DIRS))
endif

EFFECT_CPP := $(EFFECT_DIR)/Effect.cpp
EFFECT_METADATA_JSON := $(EFFECT_DIR)/metadata.json
LEGACY_HOST_SUPPORT_CPP := $(EFFECT_DIR)/HostSupport.cpp
EFFECT_LOCAL_CPP := $(filter-out $(EFFECT_CPP) $(LEGACY_HOST_SUPPORT_CPP),$(wildcard $(EFFECT_DIR)/*.cpp))

ifeq ($(wildcard $(EFFECT_CPP)),)
$(error Missing Effect.cpp for EFFECT '$(EFFECT)' at $(EFFECT_CPP))
endif

ifeq ($(wildcard $(EFFECT_METADATA_JSON)),)
$(error Missing effect metadata file for EFFECT '$(EFFECT)'. Expected $(EFFECT_METADATA_JSON))
endif

CC = $(TOOLCHAIN)gcc
CXX = $(TOOLCHAIN)g++
AS = $(TOOLCHAIN)gcc
LD = $(CXX)
OBJCOPY = $(TOOLCHAIN)objcopy
HOST_CXX ?= g++
HOST_MPG123_CFLAGS := $(shell pkg-config --cflags libmpg123 2>/dev/null || pkg-config --cflags mpg123 2>/dev/null)
HOST_MPG123_LIBS := $(shell pkg-config --libs libmpg123 2>/dev/null || pkg-config --libs mpg123 2>/dev/null)

BUILD_ROOT := build
GENERATED_BUILD_ROOT := $(BUILD_ROOT)/generated
GENERATED_EFFECT_BUILD_DIR := $(GENERATED_BUILD_ROOT)/$(EFFECT)
DEVICE_BUILD_ROOT := $(BUILD_ROOT)/device
BUILD_DIR := $(DEVICE_BUILD_ROOT)/$(EFFECT)
HOST_BUILD_ROOT := $(BUILD_ROOT)/host
HOST_BUILD_DIR := $(HOST_BUILD_ROOT)/$(EFFECT)
TEST_BUILD_ROOT := $(BUILD_ROOT)/tests
QEMU_BUILD_ROOT := $(BUILD_ROOT)/qemu
ARM_BENCH_BUILD_ROOT := $(QEMU_BUILD_ROOT)/bench
ARM_BENCH_BUILD_DIR := $(ARM_BENCH_BUILD_ROOT)/$(EFFECT)
QEMU_SMOKE_BUILD_DIR := $(QEMU_BUILD_ROOT)/smoke

GENERATED_HOST_SUPPORT_CPP := $(GENERATED_EFFECT_BUILD_DIR)/HostSupport.cpp
GENERATED_IR_LIBRARY_CPP := $(GENERATED_EFFECT_BUILD_DIR)/IrLibrary.cpp
GENERATED_IR_LIBRARY_H := $(GENERATED_EFFECT_BUILD_DIR)/IrLibrary.h
GENERATED_IR_MANIFEST_JSON := $(GENERATED_EFFECT_BUILD_DIR)/IrLibraryManifest.json
GENERATED_TEST_CLEAN_FILES := $(filter-out test/clean/.gitkeep,$(wildcard test/clean/*))
GENERATED_TEST_OUTPUT_FILES := $(filter-out test/outputs/.gitkeep,$(wildcard test/outputs/*))

COMMON_FLAGS := -Wall -Wextra -Werror -fno-builtin -fno-common -ffunction-sections -fdata-sections \
                -fsingle-precision-constant -g -mfloat-abi=hard -mthumb \
                -fstack-usage -specs=nano.specs -Wdouble-promotion -mcpu=cortex-m7 -mfpu=fpv5-sp-d16 \
                -mfp16-format=ieee -O3 -DNDEBUG
COMPILE_DEPFLAGS := -MMD -MP

CFLAGS := $(COMMON_FLAGS) -std=c11 $(CUSTOM_COMPILER_OPTIONS)
CXXFLAGS := $(COMMON_FLAGS) -std=c++20 -includecstdint -felide-constructors -Wno-psabi -fno-exceptions -fno-rtti $(CUSTOM_COMPILER_OPTIONS)
HOST_CXXFLAGS := -Wall -Wextra -Werror -O2 -g -std=c++20 -fno-rtti $(HOST_MPG123_CFLAGS)

INCLUDES := -I. -Isource -I$(POLYEND_SDK_DIR)/source -I$(POLYEND_SDK_DIR)/internal -I$(GENERATED_EFFECT_BUILD_DIR)

SRC_C := $(POLYEND_SDK_DIR)/internal/patch_main.c
SRC_CPP := $(wildcard source/*.cpp)
SRC_CPP += $(POLYEND_SDK_DIR)/internal/PatchCppWrapper.cpp
SRC_CPP += $(EFFECT_CPP)
SRC_CPP += $(EFFECT_LOCAL_CPP)
SRC_CPP += $(GENERATED_IR_LIBRARY_CPP)
OBJ := $(patsubst %.c,$(BUILD_DIR)/%.o,$(SRC_C)) $(patsubst %.cpp,$(BUILD_DIR)/%.o,$(SRC_CPP))
HOST_SRC_CPP := tools/host_runner.cpp $(wildcard source/*.cpp) $(EFFECT_CPP) $(EFFECT_LOCAL_CPP) $(GENERATED_HOST_SUPPORT_CPP) $(GENERATED_IR_LIBRARY_CPP)
HOST_OBJ := $(patsubst %.cpp,$(HOST_BUILD_DIR)/%.o,$(HOST_SRC_CPP))
ARM_BENCH_SRC_C := tools/arm_benchmark_startup.c
ARM_BENCH_SRC_CPP := tools/arm_benchmark.cpp $(wildcard source/*.cpp) $(EFFECT_CPP) $(EFFECT_LOCAL_CPP) $(GENERATED_HOST_SUPPORT_CPP) $(GENERATED_IR_LIBRARY_CPP)
ARM_BENCH_OBJ := $(patsubst %.c,$(ARM_BENCH_BUILD_DIR)/%.o,$(ARM_BENCH_SRC_C)) $(patsubst %.cpp,$(ARM_BENCH_BUILD_DIR)/%.o,$(ARM_BENCH_SRC_CPP))

LDFLAGS = -nostartfiles --specs=nosys.specs -Wl,-gc-sections -T $(POLYEND_SDK_DIR)/internal/patch_imx.ld \
	           -Wl,--defsym=PATCH_LOAD_ADDR=$(PATCH_LOAD_ADDR) -Wl,--defsym=end=__patch_bss_end

LIBS := -Wl,--start-group -lstdc++ -lc -lm -lgcc -Wl,--end-group

ifeq ($(OS),Windows_NT)
	# Windows specific variables
    RM = rmdir /s /q
    MKDIR = mkdir
    PATCH_TIMESTAMP := $(shell powershell -Command "Get-Date -Format 'yyyyMMdd_HHmmss'")
    FIX_PATH = $(subst /,\,$1)
    NULL_DEVICE = NUL
else
    # Linux/OSX specific variables
    RM = rm -rf
    MKDIR = mkdir -p
    PATCH_TIMESTAMP := $(shell date +"%Y%m%d_%H%M%S")
    FIX_PATH = $1
    NULL_DEVICE = /dev/null
endif

PATCH_ELF := $(BUILD_DIR)/$(PATCH_NAME).elf
PATCH_BIN := $(BUILD_DIR)/$(PATCH_NAME)_$(PATCH_TIMESTAMP).endl
HOST_BIN := $(HOST_BUILD_DIR)/fxpatch-host
DSP_REGRESSION_BIN := $(TEST_BUILD_ROOT)/dsp-regression
ARM_BENCH_ELF := $(ARM_BENCH_BUILD_DIR)/fxpatch-arm-bench.elf
QEMU_SMOKE_ELF := $(QEMU_SMOKE_BUILD_DIR)/qemu-smoke.elf

ifneq ($(words $(ALL_EFFECTS)),1)
all: $(foreach effect,$(ALL_EFFECTS),build-$(effect))
else
all: $(PATCH_BIN)
endif

build-%:
	$(MAKE) EFFECT=$* EFFECTS=$* PATCH_NAME=$* TOOLCHAIN=$(TOOLCHAIN) CUSTOM_COMPILER_OPTIONS='$(CUSTOM_COMPILER_OPTIONS)' PATCH_LOAD_ADDR=$(PATCH_LOAD_ADDR) all

ifneq ($(words $(ALL_EFFECTS)),1)
host: $(foreach effect,$(ALL_EFFECTS),host-build-$(effect))
else
host: $(HOST_BIN)
endif

host-build-%:
	$(MAKE) EFFECT=$* EFFECTS=$* host

host-all:
	@for effect in $(AVAILABLE_EFFECTS); do $(MAKE) EFFECT=$$effect EFFECTS=$$effect host || exit $$?; done

dsp-regression: $(DSP_REGRESSION_BIN)
	$(DSP_REGRESSION_BIN)

arm-bench: $(ARM_BENCH_ELF)

qemu-bench: $(ARM_BENCH_ELF)
	@status=0; \
	timeout 90s qemu-system-arm -M mps2-an500 -cpu cortex-m7 -nographic -monitor none -serial stdio \
		-icount shift=0,sleep=off -semihosting-config enable=on,target=native -kernel $(ARM_BENCH_ELF) || status=$$?; \
		test $$status -eq 0 -o $$status -eq 1

qemu-smoke-build: $(QEMU_SMOKE_ELF)

qemu-smoke: $(QEMU_SMOKE_ELF)
	@status=0; \
	timeout 15s qemu-system-arm -M mps2-an500 -cpu cortex-m7 -nographic -monitor none -serial stdio \
		-semihosting-config enable=on,target=native -kernel $(QEMU_SMOKE_ELF) || status=$$?; \
	test $$status -eq 0 -o $$status -eq 1

demo:
	@for effect in $(ALL_EFFECTS); do \
		PATTERN="$(PATTERN)" PRESET="$(PRESET)" ./tools/render_demo.sh $$effect || exit $$?; \
	done

demos:
	@for effect in $(ALL_EFFECTS); do \
		for pattern in mixed notes beats; do \
			PATTERN="$$pattern" PRESET="$(PRESET)" ./tools/render_demo.sh $$effect || exit $$?; \
		done; \
	done

list-effects:
	@printf '%s\n' $(AVAILABLE_EFFECTS)

list-ir:
	@node tools/list_ir.js

list-ir-sets:
	@node tools/list_ir.js sets

help:
	@echo "Available effects: $(AVAILABLE_EFFECTS)"
	@echo "Build one effect: make EFFECT=<name> TOOLCHAIN=<prefix>"
	@echo "Select IR build set for IR-capable effects: make EFFECT=<name> IR_SET=<set-name|auto>"
	@echo "Build all device patches: make all TOOLCHAIN=<prefix>"
	@echo "Build multiple effects: make EFFECTS=\"$(AVAILABLE_EFFECTS)\" TOOLCHAIN=<prefix>"
	@echo "Build host runner(s): make host [EFFECT=<name>|EFFECTS=\"...\"]"
	@echo "Build all host runners: make host-all"
	@echo "Build ARM benchmark: make arm-bench EFFECT=<name>"
	@echo "Run Cortex-M7 QEMU benchmark: make qemu-bench EFFECT=<name>"
	@echo "Run DSP regression checks: make dsp-regression"
	@echo "Build QEMU smoke test: make qemu-smoke-build"
	@echo "Run QEMU smoke test: make qemu-smoke"
	@echo "Render one demo pattern for one or all effects: make demo [EFFECT=<name>|EFFECTS=\"...\"] PATTERN=<mixed|notes|beats> PRESET=<optional>"
	@echo "Render all demo patterns for one or all effects: make demos [EFFECT=<name>|EFFECTS=\"...\"] PRESET=<optional>"
	@echo "List discovered IR files: make list-ir"
	@echo "List named IR sets: make list-ir-sets"
	@echo "Device artifacts: build/device/<effect>/"
	@echo "Host artifacts: build/host/<effect>/"
	@echo "QEMU artifacts: build/qemu/"
	@echo "Test audio: test/clean/, test/outputs/, user/test-inputs/, test/inputs/user/"

$(BUILD_DIR)/%.o: %.c | $(BUILD_DIR)
	@$(MKDIR) $(call FIX_PATH,$(dir $@)) 2>$(NULL_DEVICE) || exit 0
	$(CC) $(CFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c $< -o $@

$(BUILD_DIR)/%.o: %.cpp $(GENERATED_IR_LIBRARY_H) | $(BUILD_DIR)
	@$(MKDIR) $(call FIX_PATH,$(dir $@)) 2>$(NULL_DEVICE) || exit 0
	$(CXX) $(CXXFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c $< -o $@

$(HOST_BUILD_DIR)/%.o: %.cpp $(GENERATED_IR_LIBRARY_H) | $(HOST_BUILD_DIR)
	@$(MKDIR) $(call FIX_PATH,$(dir $@)) 2>$(NULL_DEVICE) || exit 0
	$(HOST_CXX) $(HOST_CXXFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c $< -o $@

$(ARM_BENCH_BUILD_DIR)/%.o: %.c | $(ARM_BENCH_BUILD_DIR)
	@$(MKDIR) $(call FIX_PATH,$(dir $@)) 2>$(NULL_DEVICE) || exit 0
	$(CC) $(CFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c $< -o $@

$(ARM_BENCH_BUILD_DIR)/%.o: %.cpp $(GENERATED_IR_LIBRARY_H) | $(ARM_BENCH_BUILD_DIR)
	@$(MKDIR) $(call FIX_PATH,$(dir $@)) 2>$(NULL_DEVICE) || exit 0
	$(CXX) $(CXXFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c $< -o $@

$(PATCH_ELF): $(OBJ) $(POLYEND_SDK_DIR)/internal/patch_imx.ld | $(BUILD_DIR)
	$(LD) $(CXXFLAGS) $(OBJ) -o $@ $(LDFLAGS) $(LIBS)

$(PATCH_BIN): $(PATCH_ELF) | $(BUILD_DIR)
	$(OBJCOPY) -O binary $< $@

$(HOST_BIN): $(HOST_OBJ) | $(HOST_BUILD_DIR)
	$(HOST_CXX) $(HOST_CXXFLAGS) $(HOST_OBJ) -o $@ $(HOST_MPG123_LIBS)

$(DSP_REGRESSION_BIN): tools/dsp_regression.cpp | $(TEST_BUILD_ROOT)
	$(HOST_CXX) -Wall -Wextra -Werror -O2 -g -std=c++20 -I. -Isource -I$(POLYEND_SDK_DIR)/source -I$(POLYEND_SDK_DIR)/internal $< -o $@

$(ARM_BENCH_ELF): $(ARM_BENCH_OBJ) tools/arm_benchmark.ld | $(ARM_BENCH_BUILD_DIR)
	$(LD) $(CXXFLAGS) $(ARM_BENCH_OBJ) -o $@ -nostartfiles --specs=nosys.specs -T tools/arm_benchmark.ld $(LIBS)

$(QEMU_SMOKE_ELF): tools/qemu_smoke.cpp tools/qemu_smoke_startup.c tools/qemu_smoke.ld | $(QEMU_SMOKE_BUILD_DIR)
	$(CC) $(CFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c tools/qemu_smoke_startup.c -o $(QEMU_SMOKE_BUILD_DIR)/qemu_smoke_startup.o
	$(CXX) $(CXXFLAGS) $(COMPILE_DEPFLAGS) $(INCLUDES) -c tools/qemu_smoke.cpp -o $(QEMU_SMOKE_BUILD_DIR)/qemu_smoke.o
	$(LD) $(CXXFLAGS) $(QEMU_SMOKE_BUILD_DIR)/qemu_smoke_startup.o $(QEMU_SMOKE_BUILD_DIR)/qemu_smoke.o -o $@ -nostartfiles --specs=nosys.specs -T tools/qemu_smoke.ld -Wl,--start-group -lc -lm -lgcc -Wl,--end-group

$(GENERATED_IR_MANIFEST_JSON): $(EFFECT_METADATA_JSON) tools/render_ir_library.js tools/ir_library_core.js tools/effect_metadata.js | $(GENERATED_EFFECT_BUILD_DIR)
	node tools/render_ir_library.js $(EFFECT) $(GENERATED_EFFECT_BUILD_DIR) main $(IR_SET)

$(GENERATED_IR_LIBRARY_CPP): $(GENERATED_IR_MANIFEST_JSON)

$(GENERATED_IR_LIBRARY_H): $(GENERATED_IR_MANIFEST_JSON)

$(GENERATED_HOST_SUPPORT_CPP): $(EFFECT_METADATA_JSON) $(GENERATED_IR_MANIFEST_JSON) tools/render_host_support.js tools/effect_metadata.js | $(GENERATED_EFFECT_BUILD_DIR)
	node tools/render_host_support.js $(EFFECT) > $@

$(BUILD_DIR):
	@$(MKDIR) $(call FIX_PATH,$(BUILD_DIR)) 2>$(NULL_DEVICE) || exit 0

$(HOST_BUILD_DIR):
	@$(MKDIR) $(call FIX_PATH,$(HOST_BUILD_DIR)) 2>$(NULL_DEVICE) || exit 0

$(TEST_BUILD_ROOT):
	@$(MKDIR) $(call FIX_PATH,$(TEST_BUILD_ROOT)) 2>$(NULL_DEVICE) || exit 0

$(GENERATED_EFFECT_BUILD_DIR):
	@$(MKDIR) $(call FIX_PATH,$(GENERATED_EFFECT_BUILD_DIR)) 2>$(NULL_DEVICE) || exit 0

$(ARM_BENCH_BUILD_DIR):
	@$(MKDIR) $(call FIX_PATH,$(ARM_BENCH_BUILD_DIR)) 2>$(NULL_DEVICE) || exit 0

$(QEMU_SMOKE_BUILD_DIR):
	@$(MKDIR) $(call FIX_PATH,$(QEMU_SMOKE_BUILD_DIR)) 2>$(NULL_DEVICE) || exit 0

clean:
ifeq ($(OS),Windows_NT)
	@if exist $(BUILD_ROOT) $(RM) $(BUILD_ROOT)
	@for %%f in ($(GENERATED_TEST_CLEAN_FILES)) do if exist "%%f" del /q "%%f"
	@for %%f in ($(GENERATED_TEST_OUTPUT_FILES)) do if exist "%%f" del /q "%%f"
else
	$(RM) $(BUILD_ROOT)
	$(RM) $(GENERATED_TEST_CLEAN_FILES) $(GENERATED_TEST_OUTPUT_FILES)
endif

-include $(OBJ:.o=.d) $(HOST_OBJ:.o=.d) $(ARM_BENCH_OBJ:.o=.d)

.PHONY: all arm-bench build-% clean demo demos dsp-regression help host host-all host-build-% list-effects list-ir list-ir-sets qemu-bench qemu-smoke qemu-smoke-build
