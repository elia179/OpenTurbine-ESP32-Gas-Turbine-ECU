#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstring>
#include <iostream>
class Print;
#include <freertos/FreeRTOS.h>
using std::max;using std::min;
#include "../../src/engine/SafetyMonitor.h"
#include "../../src/engine/controllers/ThrottleSlew.h"
#include "../../src/engine/sequencer/blocks/CooldownSpin.h"
#include "../../src/engine/sequencer/blocks/FinalStop.h"
#include "../../src/engine/sequencer/blocks/SafetyHold.h"
#include "temperature_test_bindings.h"
bool HardwareConfig::hasStarter = true;
bool HardwareConfig::hasOilPump = true;
bool HardwareConfig::hasOilScavengePump = true;
bool HardwareConfig::hasCoolFan = false, HardwareConfig::hasFuelSol = false;
bool HardwareConfig::hasIgniter = false, HardwareConfig::hasIgniter2 = false;
bool HardwareConfig::hasGlowPlug = false, HardwareConfig::hasFuelPump2 = false;
bool HardwareConfig::hasPropPitch = false, HardwareConfig::hasStarterEn = false;
bool HardwareConfig::hasBleedValve = false, HardwareConfig::hasAfterburner = false;
bool HardwareConfig::hasAirstarterSol = false, HardwareConfig::hasAbSol = false;
bool HardwareConfig::hasAbPump = false;
int8_t HardwareConfig::outputActuatorForId(const char*) { return -1; }
Config::Rule Config::rules[Config::MAX_RULES] = {};
int Config::ruleCount = 0;
bool Config::cooldownUseStarter = true;
bool Config::cooldownUseOilPump = false;
bool Config::cooldownKeepOilOnExit = false;
void FlightRecorder::logAbort(const char*, const char*) {}
static int trips=0;
static void trip(){++trips;}
static void close(float a,float b){assert(std::fabs(a-b)<.001f);}
float Config::fuelPumpMinPct = 10;
float Config::throttleIdleMaxPct = 20;
float Config::limpMaxThrottlePct = 15;
bool Config::safetyHoldCheckBattery = false;

static void checkStartFeedback() {
    using namespace FeedbackRequirements;
    auto& ed = EngineData::instance();
    ed.mode = SysMode::STANDBY;
    auto check = [&](bool& required, volatile bool& healthy, Sensor sensor) {
        required = true;
        healthy = false;
        assert(requiredStartFailureMask(ed, 100) == sensor);
        assert(eligibleStartOverride(ed, 100) == sensor);
        healthy = true;
        assert(requiredStartFailureMask(ed, 100) == NONE);
        required = false;
    };
    HardwareConfig::startupSeqLen = 2;
    strcpy(HardwareConfig::startupSeq[0], "SafetyHold");
    strcpy(HardwareConfig::startupSeq[1], "FuelPumpIdle");
    HardwareConfig::hasN1Rpm = HardwareConfig::hasN2Rpm = true;
    HardwareConfig::hasP1 = HardwareConfig::hasP2 = true;
    HardwareConfig::hasOilPress = HardwareConfig::hasOilTemp = true;
    HardwareConfig::hasFlame = HardwareConfig::hasFuelPress = true;
    HardwareConfig::hasBattVoltage = HardwareConfig::hasTot = true;
    Config::egtSource = 1;
    HardwareConfig::hasTorque = true;
    Config::torqueTripLimit = 100;
    check(Config::torqueTripEnabled, ed.torqueHealthy, TORQUE);
    check(Config::safetyHoldCheckN1, ed.n1Healthy, N1);
    check(Config::safetyHoldCheckN2, ed.n2Healthy, N2);
    check(Config::safetyHoldCheckP1, ed.p1Healthy, P1);
    check(Config::safetyHoldCheckP2, ed.p2Healthy, P2);
    check(Config::safetyHoldCheckOil, ed.oilHealthy, OIL_PRESSURE);
    check(Config::safetyHoldCheckEgt, ed.totHealthy, EGT);
    check(Config::safetyHoldCheckBattery, ed.battHealthy, BATTERY);
    check(Config::safetyHoldCheckFlame, ed.flameHealthy, FLAME);
    check(HardwareConfig::safetyOilTempHigh, ed.oilTempHealthy, OIL_TEMP);
    check(HardwareConfig::safetyFuelPressLow, ed.fuelPressHealthy, FUEL_PRESSURE);
    check(HardwareConfig::hasThrottleInput, ed.throttleInputValid, THROTTLE);
    check(HardwareConfig::hasIdleInput, ed.idleInputValid, IDLE);
    HardwareConfig::hasIdleInput = true;
    ed.idleInputValid = false;
    Config::safetyHoldCheckEgt = true;
    ed.totHealthy = false;
    assert(requiredStartFailureMask(ed,100) == (IDLE | EGT));
    assert(eligibleStartOverride(ed,100) == NONE);
    Config::safetyHoldCheckEgt = false;
    HardwareConfig::hasDynamicIdle = true;
    for (int i : {2,3}) {
        Config::idleSource = i;
        ed.p1Healthy = i != 2;
        ed.p2Healthy = i != 3;
        assert(eligibleStartOverride(ed,100) == NONE);
        Config::safetyHoldCheckEgt = true;
        assert(eligibleStartOverride(ed,100) == NONE);
        Config::safetyHoldCheckEgt = false;
    }
    HardwareConfig::hasDynamicIdle = false;
    Config::idleSource = 0;
    HardwareConfig::hasIdleInput = false;
    HardwareConfig::startupSeqLen = 0;
    HardwareConfig::hasN1Rpm = HardwareConfig::hasN2Rpm = false;
    HardwareConfig::hasP1 = HardwareConfig::hasP2 = false;
    HardwareConfig::hasOilPress = HardwareConfig::hasOilTemp = false;
    HardwareConfig::hasFlame = HardwareConfig::hasFuelPress = false;
    HardwareConfig::hasBattVoltage = HardwareConfig::hasTot = false;
    HardwareConfig::hasTorque = false;
    Config::torqueTripLimit = 0;
}

#include "../../src/engine/sequencer/blocks/TempConfirm.h"
#include "../../src/engine/sequencer/blocks/FlameConfirm.h"
HardwareConfig::SeqWaitInput HardwareConfig::startupWaitInputs[HardwareConfig::MAX_SEQ_BLOCKS] = {};
int main(){
 {
    auto& d=EngineData::instance();
    d.mode=SysMode::STARTUP; d.limpMode=true;
    d.totHealthy=d.flameHealthy=false;
    HardwareConfig::startupSeqLen=1; d.seqBlockIdx=0;
    TempConfirm temp; FlameConfirm flame;
    temp.timeoutMs=flame.timeoutMs=100;
    for (IBlock* b : {static_cast<IBlock*>(&temp),static_cast<IBlock*>(&flame)}) {
        d.limpOverrideSensor=b==&temp ? FeedbackRequirements::EGT : FeedbackRequirements::FLAME;
        strcpy(HardwareConfig::startupSeq[0],b->name());
        b->onEnter(); assert(b->tick()==BlockResult::Running);
        fakeMillisClock()+=101; assert(b->tick()==BlockResult::WaitAbort);
    }
    d.limpMode=false; d.limpOverrideSensor=0; d.faultDescription[0]=0;
    HardwareConfig::startupSeqLen=0;
 }
 checkStartFeedback();
 auto& ed=EngineData::instance();SafetyMonitor monitor;
 HardwareConfig::hasTot=true;HardwareConfig::hasThrottle=true;
 HardwareConfig::safetyOvertemp=true;Config::totLimit=700;Config::egtSource=1;
 Config::startupEgtLimitC=900;Config::startupEgtDwellC=800;Config::startupEgtDwellMs=500;
 ed.mode=SysMode::STARTUP;ed.totHealthy=true;ed.tot=750;
 auto reset=[&](){trips=0;monitor.begin(trip,trip);monitor.clearFault();fakeMillisClock()=100;};
 reset();Config::startupEgtGuardEnabled=false;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"OVERTEMP"));
 reset();Config::startupEgtGuardEnabled=true;monitor.check();assert(trips==0);
 ed.tot=900;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"STARTUP_OVERTEMP"));
 reset();HardwareConfig::safetyOvertemp=false;ed.tot=800;monitor.check();assert(trips==0);
 fakeMillisClock()=599;monitor.check();assert(trips==0);fakeMillisClock()=600;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"STARTUP_TEMP_DWELL"));
 reset();ed.tot=850;monitor.check();ed.mode=SysMode::STANDBY;fakeMillisClock()=500;monitor.check();ed.mode=SysMode::STARTUP;fakeMillisClock()=600;monitor.check();assert(trips==0);
 reset();ed.totHealthy=false;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"STARTUP_TEMP_SENSOR"));ed.totHealthy=true;
 // Explicit missing-temperature start override applies to the startup guard
 // too, but another override and healthy temperature trips remain authoritative.
 reset();ed.totHealthy=false;ed.limpMode=true;ed.limpOverrideSensor=FeedbackRequirements::EGT;
 monitor.check();assert(trips==0);fakeMillisClock()=700;monitor.check();assert(trips==0);
 reset();ed.limpOverrideSensor=FeedbackRequirements::N1;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"STARTUP_TEMP_SENSOR"));
 reset();ed.limpOverrideSensor=FeedbackRequirements::EGT;ed.totHealthy=true;ed.tot=950;
 monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"STARTUP_OVERTEMP"));
 ed.limpMode=false;ed.limpOverrideSensor=FeedbackRequirements::NONE;
 reset();ed.mode=SysMode::RUNNING;HardwareConfig::safetyOvertemp=true;ed.tot=750;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"OVERTEMP"));
 reset();HardwareConfig::hasTit=true;Config::egtSource=2;Config::titLimit=720;ed.titHealthy=true;ed.tit=710;ed.tot=950;monitor.check();assert(trips==0);ed.tit=730;fakeMillisClock()=200;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"OVERTEMP"));
 Config::egtSource=1;ed.tot=750;ed.mode=SysMode::STARTUP;ed.throttleDemand=.8f;
 ThrottleSlew slew;slew.rampUpMs=0;slew.rampDownMs=0;slew.n1PullbackEnabled=false;slew.totSoftLimit=700;slew.totHardLimit=750;slew.minPullbackThrottle=.1f;
 slew.begin();fakeMillisClock()+=10;slew.tick();close(ed.throttleDemand,.8f); // startup-only guard owns temperature
 ed.mode=SysMode::RUNNING;fakeMillisClock()+=10;slew.tick();close(ed.throttleDemand,.1f);
 Config::startupEgtGuardEnabled=false;ed.mode=SysMode::STARTUP;ed.throttleDemand=.8f;slew.begin();fakeMillisClock()+=10;slew.tick();close(ed.throttleDemand,.1f); // fallback
 Config::startupEgtGuardEnabled=true;ed.throttleDemand=.8f;ed.p1=10;ed.p1Healthy=true;slew.p1PullbackEnabled=true;slew.p1SoftLimit=5;slew.p1HardLimit=10;slew.begin();fakeMillisClock()+=10;slew.tick();close(ed.throttleDemand,.1f); // other pullbacks unchanged
 HardwareConfig::safetyOvertemp=false;HardwareConfig::safetyHotStart=false;Config::pullbackEgtEnabled=false;
 ed.mode=SysMode::RUNNING;ed.totHealthy=false;slew.p1PullbackEnabled=false;ed.throttleDemand=.1f;slew.begin();ed.throttleDemand=.8f;
 fakeMillisClock()+=10;slew.tick();close(ed.throttleDemand,.8f); // startup-only guard must not demand its sensor in Running
 HardwareConfig::safetyHotStart=true;ed.throttleDemand=.1f;slew.begin();ed.throttleDemand=.8f;fakeMillisClock()+=10;slew.tick();close(ed.throttleDemand,.8f);
 ed.mode=SysMode::STANDBY;assert(FeedbackRequirements::egtForProtectionOrControl());

 // Display the actual guard, not the mere presence of an unhealthy sensor.
 ed.mode=SysMode::RUNNING;ed.totHealthy=false;HardwareConfig::safetyOvertemp=false;
 ed.throttleDemand=.1f;slew.begin();ed.throttleDemand=.8f;fakeMillisClock()+=10;slew.tick();
 assert(!ed.throttleFeedbackInhibited);close(ed.throttleDemand,.8f);
 HardwareConfig::safetyOvertemp=true;ed.throttleDemand=.1f;slew.begin();ed.throttleDemand=.8f;
 fakeMillisClock()+=10;slew.tick();assert(ed.throttleFeedbackInhibited);close(ed.throttleDemand,.1f);
 ed.limpOverrideSensor=FeedbackRequirements::EGT;ed.limpMode=true;
 fakeMillisClock()+=10;slew.tick();assert(!ed.throttleFeedbackInhibited);close(ed.throttleDemand,.8f);
 ed.limpOverrideSensor=FeedbackRequirements::NONE;ed.limpMode=false;ed.totHealthy=true;ed.tot=20;
 fakeMillisClock()+=10;slew.tick();assert(!ed.throttleFeedbackInhibited);
 ed.throttleFeedbackInhibited=true;slew.reset();assert(!ed.throttleFeedbackInhibited);
 // Individual startup switches preserve values but suppress their own trips.
 HardwareConfig::safetyHotStart=false;HardwareConfig::safetyOvertemp=false;ed.totHealthy=true;
 Config::startupEgtGuardEnabled=true;Config::startupEgtImmediateEnabled=false;Config::startupEgtDwellEnabled=false;
 reset();ed.mode=SysMode::STARTUP;ed.tot=950;monitor.check();fakeMillisClock()=700;monitor.check();assert(trips==0);
 assert(Config::startupEgtLimitC==900 && Config::startupEgtDwellC==800);
 Config::startupEgtImmediateEnabled=true;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"STARTUP_OVERTEMP"));
 Config::startupEgtGuardEnabled=false;HardwareConfig::hasP1=true;ed.p1Healthy=true;ed.p1=10;
 Config::p1TripLimit=4;Config::p1TripConfirmMs=0;Config::p1TripEnabled=false;
 reset();ed.mode=SysMode::RUNNING;monitor.check();assert(trips==0);assert(!FeedbackRequirements::p1ForProtectionOrControl());
 Config::p1TripEnabled=true;assert(FeedbackRequirements::p1ForProtectionOrControl());monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"P1_HIGH"));Config::p1TripEnabled=false;
 HardwareConfig::hasP2=true;ed.p2Healthy=true;ed.p2=10;Config::p2TripLimit=4;Config::p2TripConfirmMs=0;
 reset();Config::p2TripEnabled=false;monitor.check();assert(trips==0);Config::p2TripEnabled=true;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"P2_HIGH"));Config::p2TripEnabled=false;
 HardwareConfig::hasTorque=true;ed.torqueHealthy=true;ed.torque=100;Config::torqueTripLimit=50;Config::torqueTripConfirmMs=0;
 reset();Config::torqueTripEnabled=false;monitor.check();assert(trips==0);Config::torqueTripEnabled=true;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"TORQUE_HIGH"));Config::torqueTripEnabled=false;
 HardwareConfig::hasN1Rpm=true;ed.n1Healthy=true;ed.n1Rpm=1000;monitor.minRpm=5000;
 reset();Config::underspeedEnabled=false;monitor.check();assert(trips==0);Config::underspeedEnabled=true;fakeMillisClock()=700;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"UNDERSPEED"));
 HardwareConfig::safetyFlameout=true;monitor.flameoutSource=2;monitor.flameoutN1MinRpm=500;
 ed.flameMonitorActive=true;
 reset();monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"UNDERSPEED"));
 Config::underspeedEnabled=false;reset();monitor.check();assert(trips==0);
 HardwareConfig::safetyFlameout=false;ed.flameMonitorActive=false;

 // Both shaft trips require fresh readings, including when fast acceleration
 // makes the RPM health classifier report a jump.
 HardwareConfig::hasN2Rpm=true;monitor.rpmLimit=5000;monitor.n2RpmLimit=5000;
 ed.n1Healthy=false;ed.n2Healthy=false;ed.n1Rpm=6000;ed.n2Rpm=6000;
 for (bool n2 : {false,true}) {
   HardwareConfig::safetyOverspeed=!n2;HardwareConfig::safetyN2Overspeed=n2;
   auto& seq=n2?ed.n2SampleSeq:ed.n1SampleSeq;
   auto& stamp=n2?ed.n2SampleMs:ed.n1SampleMs;
   reset();seq=1;stamp=100;monitor.check();assert(trips==0);
   fakeMillisClock()=350;monitor.check();assert(trips==0);
   seq=2;stamp=350;monitor.check();
   assert(trips==1&&!strcmp(monitor.lastFault(),n2?"N2_OVERSPEED":"OVERSPEED"));
   reset();seq=3;stamp=100;monitor.check();assert(trips==0);
   fakeMillisClock()=700;monitor.check();assert(trips==0);
   seq=4;stamp=700;monitor.check();assert(trips==0);
   fakeMillisClock()=950;seq=5;stamp=950;monitor.check();assert(trips==1);
 }
 HardwareConfig::safetyOverspeed=false;HardwareConfig::safetyN2Overspeed=false;
 std::cout<<"Independent underspeed and fresh-sample shaft overspeed checks passed.\n";
 // One configurable oil-pressure trip: one threshold, confirmation and enable.
 Config::underspeedEnabled=false;HardwareConfig::hasOilPress=true;
 HardwareConfig::hasOilLoop=false;HardwareConfig::safetyLowOil=true;
 ed.oilHealthy=true;ed.oilMinBar=1.2f;ed.oilPressure=.8f;monitor.lowOilConfirmMs=250;monitor.checkIntervalMs=1;
 reset();ed.mode=SysMode::RUNNING;monitor.check();assert(trips==0);
 fakeMillisClock()=349;monitor.check();assert(trips==0);
 fakeMillisClock()=350;monitor.check();assert(trips==1&&!strcmp(monitor.lastFault(),"LOW_OIL"));
 reset();ed.oilPressure=1.2f;monitor.check();fakeMillisClock()=500;monitor.check();assert(trips==0);
 HardwareConfig::safetyLowOil=false;ed.oilPressure=0;
 monitor.check();fakeMillisClock()=900;monitor.check();assert(trips==0);
 assert(ed.oilMinBar==1.2f); // disabling preserves its reference
 // Every phase choice, both sensor types, disabled phases and fresh timers.
 HardwareConfig::safetyLowOil=true;Config::oilRunningMin=1.2f;
 for(int modes : {2,4,6}) for(SysMode mode : {SysMode::STANDBY,SysMode::STARTUP,SysMode::RUNNING,SysMode::SHUTDOWN,SysMode::FAULT}) {
   Config::oilSafetyModes=modes;ed.mode=mode;ed.oilPressure=.8f;
   reset();monitor.check();fakeMillisClock()=350;monitor.check();
   assert((trips==1)==PressureSafety::monitors(modes,mode));
 }
 ed.mode=SysMode::RUNNING;ed.oilHealthy=false;
 for(int modes : {2,4,6}) {
   ed.automaticLimpLatched=false;ed.limpMode=false;Config::oilSafetyModes=modes;
   reset();monitor.check();fakeMillisClock()=650;monitor.check();
   assert(ed.automaticLimpLatched==(modes!=2));assert(trips==0);
   if (ed.automaticLimpLatched) {
       assert(ed.runningFeedbackLost);
       ed.oilHealthy=true; ed.oilPressure=5; fakeMillisClock()+=100; monitor.check();
       assert(!ed.runningFeedbackLost && ed.automaticLimpLatched && ed.limpMode);
       ed.oilHealthy=false; fakeMillisClock()+=100; monitor.check(); assert(ed.runningFeedbackLost);
   }
 }
 ed.automaticLimpLatched=false;ed.limpMode=false;ed.oilHealthy=true;
 HardwareConfig::safetyLowOil=false;HardwareConfig::safetyFuelPressLow=true;
 HardwareConfig::hasFuelPress=true;ed.fuelPressHealthy=true;ed.fuelPressure=.8f;
 monitor.fuelPressMin=1.2f;monitor.fuelPressConfirmMs=250;
 for(int modes : {2,4,6}) for(SysMode mode : {SysMode::STANDBY,SysMode::STARTUP,SysMode::RUNNING,SysMode::SHUTDOWN,SysMode::FAULT}) {
   Config::fuelPressureSafetyModes=modes;ed.mode=mode;
   reset();monitor.check();fakeMillisClock()=350;monitor.check();
   assert((trips==1)==PressureSafety::monitors(modes,mode));
 }
 ed.mode=SysMode::RUNNING;ed.fuelPressHealthy=false;
 for(int modes : {2,4,6}) {
   ed.automaticLimpLatched=false;ed.limpMode=false;Config::fuelPressureSafetyModes=modes;
   reset();monitor.check();fakeMillisClock()=650;monitor.check();
   assert(ed.automaticLimpLatched==(modes!=2));assert(trips==0);
 }
 ed.automaticLimpLatched=false;ed.limpMode=false;ed.fuelPressHealthy=true;
 Config::fuelPressureSafetyModes=4;ed.mode=SysMode::STARTUP;
 reset();monitor.check();fakeMillisClock()=1000;monitor.check();assert(trips==0);
 ed.mode=SysMode::RUNNING;fakeMillisClock()=1100;monitor.check();assert(trips==0);
 fakeMillisClock()=1349;monitor.check();assert(trips==0);fakeMillisClock()=1350;monitor.check();assert(trips==1);
 // A disabled phase clears partially accumulated confirmation time.
 reset();ed.mode=SysMode::RUNNING;monitor.check();fakeMillisClock()=200;monitor.check();
 ed.mode=SysMode::STARTUP;fakeMillisClock()=300;monitor.check();ed.mode=SysMode::RUNNING;
 fakeMillisClock()=400;monitor.check();fakeMillisClock()=649;monitor.check();assert(trips==0);
 fakeMillisClock()=650;monitor.check();assert(trips==1);
 for(const char* role : {"low_oil_switch","oil_zero_switch"}) {
   assert(!PressureSafety::blocksStart(role,true,true,true));
   assert(!PressureSafety::blocksStart(role,true,false,true));
   assert(PressureSafety::blocksStart(role,false,false,true));
   assert(!PressureSafety::blocksStart(role,false,false,false));
 }
 for(const char* role : {"inhibit_start","fault","estop"}) {
   assert(PressureSafety::blocksStart(role,true,true,false));
   assert(PressureSafety::blocksStart(role,false,false,false));
   assert(!PressureSafety::blocksStart(role,true,false,true));
 }
 assert(!PressureSafety::blocksStart("generic",false,true,true));
 std::cout<<"Oil/fuel phase matrices, fresh confirmation, pressure-switch START and independent interlocks passed.\n";
 // A skipped cooldown must leave earlier sequence outputs alone. Recorded
 // heat starts cooling even if ignition was external, and only owned outputs
 // are released when an active cooldown ends.
 CooldownSpin cooldown;
 ed.mode=SysMode::SHUTDOWN;ed.tot=400;ed.totHealthy=true;
 ed.combustionAttempted=false;ed.thermallyLoaded=false;
 ed.starterDemand=.2f;ed.starterEnabled=true;ed.oilPumpPct=35;ed.oilScavengeDemand=.6f;
 cooldown.onEnter();assert(cooldown.tick()==BlockResult::Complete);cooldown.onExit();
 assert(ed.starterEnabled && ed.starterDemand==.2f && ed.oilPumpPct==35 && ed.oilScavengeDemand==.6f);
 ed.thermallyLoaded=true;cooldown.onEnter();assert(cooldown.tick()==BlockResult::Running);
 assert(ed.starterDemand==cooldown.starterCoolPct);
 cooldown.onExit();
 assert(!ed.starterEnabled && ed.starterDemand==0 && ed.oilPumpPct==35 && ed.oilScavengeDemand==.6f);
 Config::cooldownUseOilPump=true;HardwareConfig::hasOilPress=false;
 cooldown.onEnter();cooldown.requestSkip();assert(cooldown.tick()==BlockResult::Complete);
 cooldown.onExit();assert(ed.oilPumpPct==0 && !ed.starterEnabled);
 Config::cooldownKeepOilOnExit=true;
 cooldown.onEnter();assert(cooldown.tick()==BlockResult::Running);
 cooldown.requestSkip();assert(cooldown.tick()==BlockResult::Complete);
 cooldown.onExit();assert(ed.oilPumpPct==cooldown.oilCoolPct && !ed.starterEnabled);
 cooldown.onEnter();assert(cooldown.tick()==BlockResult::Running);
 cooldown.onExit();assert(ed.oilPumpPct==0);
 std::cout<<"Cooldown heat gate, output ownership, skip and oil handoff passed.\n";
 FinalStop finalStop;
 using StopSpeed = FinalStop::SpeedSource;
 finalStop.timeoutMs = 1000;
 auto beginFinalStop = [&](StopSpeed source) {
   finalStop.speedSource = source;
   fakeMillisClock() = 100;
   ed.oilPumpPct = 40;
   finalStop.onEnter();
 };
 HardwareConfig::hasN1Rpm = HardwareConfig::hasN2Rpm = true;
 ed.n1Healthy = ed.n2Healthy = true;
 ed.n1Rpm = 100;
 ed.n2Rpm = 4500;
 beginFinalStop(StopSpeed::BothFitted);
 assert(finalStop.tick() == BlockResult::Running && ed.oilPumpPct == 40);
 ed.n2Rpm = 100;
 ed.n2Healthy = false;
 assert(finalStop.tick() == BlockResult::Running && ed.oilPumpPct == 40);
 ed.n2Healthy = true;
 assert(finalStop.tick() == BlockResult::Complete && ed.oilPumpPct == 0);
 HardwareConfig::hasN1Rpm = false;
 beginFinalStop(StopSpeed::N2);
 assert(finalStop.tick() == BlockResult::Complete && ed.oilPumpPct == 0);
 beginFinalStop(StopSpeed::N1);
 fakeMillisClock() = 1099;
 assert(finalStop.tick() == BlockResult::Running && ed.oilPumpPct == 40);
 fakeMillisClock() = 1100;
 assert(finalStop.tick() == BlockResult::TimeoutContinue && ed.oilPumpPct == 0);
 finalStop.oilScavengeMs = 300;
 beginFinalStop(StopSpeed::TimerOnly);
 assert(finalStop.tick() == BlockResult::Running && ed.oilPumpPct == 40);
 fakeMillisClock() = 1100;
 assert(finalStop.tick() == BlockResult::Running && ed.oilPumpPct == 0 && ed.oilScavengeDemand == 1);
 fakeMillisClock() = 1400;
 assert(finalStop.tick() == BlockResult::Complete);
 finalStop.onExit();
 assert(ed.oilScavengeDemand == 0);
 std::cout<<"Final stop shaft selection, missing/unhealthy feedback, timed delay and scavenge passed.\n";
 SafetyHold finalChecks;
 finalChecks.checkN1 = false;
 finalChecks.checkEgt = finalChecks.checkBattery = true;
 finalChecks.finalCheckEgt = 400;
 finalChecks.maxEgt = 600;
 finalChecks.minBattery = 12;
 finalChecks.maxBattery = 15;
 finalChecks.holdMs = 500;
 finalChecks.timeoutMs = 1000;
 HardwareConfig::hasTot = HardwareConfig::hasBattVoltage = true;
 Config::egtSource = 1;
 ed.mode = SysMode::STARTUP;
 ed.benchMode = ed.limpMode = false;
 ed.totHealthy = ed.battHealthy = true;
 fakeMillisClock() = 100;
 finalChecks.onEnter();
 ed.tot = 400;
 ed.battVoltage = 15;
 assert(finalChecks.tick() == BlockResult::Running);
 fakeMillisClock() = 400;
 ed.tot = 601;
 assert(finalChecks.tick() == BlockResult::Running);
 ed.tot = 600;
 ed.battVoltage = 12;
 fakeMillisClock() = 500;
 assert(finalChecks.tick() == BlockResult::Running);
 fakeMillisClock() = 999;
 assert(finalChecks.tick() == BlockResult::Running);
 fakeMillisClock() = 1000;
 assert(finalChecks.tick() == BlockResult::Complete);
 finalChecks.onEnter();
 ed.battVoltage = 11.9f;
 fakeMillisClock() = 2000;
 assert(finalChecks.tick() == BlockResult::Fault);
 finalChecks.minBattery = NAN;
 ed.totSampleMs = millis();
 finalChecks.onEnter();
 assert(finalChecks.tick() == BlockResult::Running);
 fakeMillisClock() = 2500;
 assert(finalChecks.tick() == BlockResult::Complete);
 finalChecks.onEnter();
 ed.limpMode = true;
 ed.limpOverrideSensor = FeedbackRequirements::EGT;
 fakeMillisClock() = 3500;
 assert(finalChecks.tick() == BlockResult::Fault); // stale despite healthy flag
 ed.limpMode = false;
 ed.limpOverrideSensor = 0;
 finalChecks.onEnter();
 ed.battHealthy = false;
 fakeMillisClock() = 4500;
 ed.totSampleMs = millis();
 assert(finalChecks.tick() == BlockResult::Fault);
 std::cout<<"Final startup ranges, inclusive bounds, stable timer reset, timeout, open bound and sensor health passed.\n";
 auto& ignition = HardwareConfig::channelRegistry.outputs[0];
 strcpy(ignition.id, "bench_igniter");
 strcpy(ignition.purpose, "igniter");
 HardwareConfig::channelRegistry.outputCount = 1;
 ed.sequenceIgnitionMask = 0;
 trackStartupIgnitionDemand("bench_igniter", 4, 1.0f);
 assert(ed.sequenceIgnitionMask == 1);
 ed.starterDemand = .4f;
 ed.starterEnabled = true;
 finalChecks.onExit();
 assert(ed.starterDemand == 0 && !ed.starterEnabled && ed.sequenceIgnitionMask == 0);
 finalChecks.turnOffStarterOnExit = false;
 finalChecks.turnOffStarterEnOnExit = false;
 finalChecks.turnOffIgniterOnExit = false;
 trackStartupIgnitionDemand("bench_igniter", 4, 1.0f);
 ed.starterDemand = .4f;
 ed.starterEnabled = true;
 finalChecks.onExit();
 assert(ed.starterDemand == .4f && ed.starterEnabled && ed.sequenceIgnitionMask == 1);
 trackStartupIgnitionDemand("bench_igniter", 4, 0.0f);
 assert(ed.sequenceIgnitionMask == 0);
 std::cout<<"Production temperature safety: startup immediate/dwell, independent enable, normal fallback, Running takeover, selected TOT/TIT, sensor loss, new-start reset, temperature-only pullback pause and pressure limiting passed.\n";
}
