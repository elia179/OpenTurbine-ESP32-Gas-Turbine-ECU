#define OT_PCB_POWER_TEST
#define OT_PLATFORM_ESP32S3
#include "../../src/hal/actuators/PcbPowerStage.cpp"
#include <iostream>
#include "../../src/engine/FaultEpisodeLatch.h"
#include <cstdlib>
using namespace PcbPowerStage;
static void reset(){
 Mock::csaPresent=false;PcbProfileManager::catalog()->powerUsesDrv8353s=false;
 Mock::transactionDelayMs=0;state=State::Off;recoverableFault=false;latch=3;heartbeat=false;Mock::i2cFail=Mock::lockFail=Mock::readCorrupt=Mock::persistentFault=false;
 Mock::regs[0]=255;Mock::regs[1]=255;Mock::regs[2]=0;Mock::regs[3]=255;
 Mock::selected=-1;Mock::bit=0;Mock::spiWrites=Mock::unsafeConfig=0;Mock::writes.clear();
 memset(Mock::driver,0,sizeof(Mock::driver));memset(Mock::gpio,0,sizeof(Mock::gpio));
 HardwareConfig::channelRegistry.outputCount=6;
 for(int i=0;i<6;i++){auto& c=HardwareConfig::channelRegistry.outputs[i];c.pin=profile()->powerInh[i];c.driver=ChannelRegistry::Pwm;c.pwmZeroMode=1;}
 EngineData::instance().hardwareReady=true;EngineData::instance().hardwareFault[0]=0;clockMs=1000;
}
static void run(unsigned ms){for(unsigned i=0;i<ms;i+=5){clockMs+=5;service(true);}}
int main(int argc,char** argv){
 // Two status checks per 400 Hz cycle must record only one persistent fault.
 FaultEpisodeLatch notification;bool engineLatched=false;unsigned notifications=0;
 assert(!notification.shouldReport(false,false));
 for(unsigned cycle=0;cycle<12000;++cycle)for(unsigned check=0;check<2;++check){
   if(notification.shouldReport(true,engineLatched)){++notifications;engineLatched=true;}
 }
 assert(notifications==1);
 // A new PCB fault during an unrelated fault shutdown is still reported.
 FaultEpisodeLatch additional;assert(additional.shouldReport(true,true));assert(!additional.shouldReport(true,true));
 // Recovery, and acknowledgement followed by a reasserted fault, each re-arm it.
 assert(!notification.shouldReport(false,true));assert(notification.shouldReport(true,true));
 assert(!notification.shouldReport(true,true));assert(notification.shouldReport(true,false));
 assert(!notification.shouldReport(true,true));
 const unsigned frequency=argc>1?std::atoi(argv[1]):10000;
 // Both active-low chip selects must preserve all six INL bits and deselect the other chip.
 for(unsigned value=0;value<256;value++)for(uint8_t chip=0;chip<2;chip++){
   const auto selected=Drv8350Protocol::csLatch(value,chip,true),released=Drv8350Protocol::csLatch(selected,chip,false);
   assert((selected&0xfc)==(value&0xfc));assert(!(selected&(1U<<chip)));assert(selected&(1U<<(chip^1)));
   assert(released==uint8_t(value|3));
 }

 assert(Drv8350Protocol::gateHS==0x300 && Drv8350Protocol::gateHSLocked==0x600 && Drv8350Protocol::gateLS==0x300);
 assert((Drv8350Protocol::control & 0x400)==0);assert((Drv8350Protocol::ocp & 15)==1);
 assert(((Drv8350Protocol::ocp>>4)&3)==2); // 4 us hardware overcurrent deglitch
 reset();for(int pin:profile()->powerInh)assert(attach(pin,frequency));
 begin(true);assert(!ready());assert(Mock::writes.size()>=3);
 assert((Mock::writes[0]==std::array<int,2>{1,3}));assert((Mock::writes[2]==std::array<int,2>{3,0}));
 write(37,1);assert(Mock::regs[1]==3);run(200);assert(!ready()&&Mock::spiWrites==0);run(100);
 assert(ready()&&EngineData::instance().hardwareReady&&Mock::spiWrites==10&&Mock::unsafeConfig==0);
 assert(!strcmp(driverState(0),"Responding")&&!strcmp(driverState(1),"Responding"));
 Mock::driver[1][0]=0x100;
 assert(!verifyDriver(1)&&!strcmp(driverState(1),"Fault")&&!strcmp(driverState(0),"Responding"));
 Mock::driver[1][0]=0;assert(verifyDriver(1));
 Mock::driver[0][2]^=1;
 assert(!verifyDriver(0)&&!strcmp(driverState(0),"Not responding")&&!strcmp(driverState(1),"Responding"));
 Mock::driver[0][2]^=1;assert(verifyDriver(0));

 for(int i=0;i<6;i++)assert(waves[i].timer&&waves[i].gen&&waves[i].timer->group==i/3);
 for(int group=0;group<2;group++){assert(PcbPowerStage::sync[group]->software&&PcbPowerStage::sync[group]->owner);assert(!groupSync[group]->software&&groupSync[group]->propagate);}
 assert(!attach(37,99)&&!attach(37,20001));assert(attach(37,frequency));
 for(int i=0;i<6;i++){assert(waves[i].period==5000000UL/frequency);assert(waves[i].timer->phase==(uint64_t(waves[i].period)*((i%3)*2+(i/3?1:0))/6)%waves[i].period);}
 // Each INL control preserves every unrelated phase/CS bit, including SPI polls.
 for(int i=0;i<6;i++)write(profile()->powerInh[i],.5f);
 assert(Mock::regs[1]==3);run(20);assert(Mock::regs[1]==255);run(100);assert(ready()&&Mock::regs[1]==255);
 for(int i=0;i<6;i++){write(profile()->powerInh[i],0);assert(!(Mock::regs[1]&(1<<(i+2))));}
 for(int i=0;i<6;i++){write(profile()->powerInh[i],1);assert(waves[i].gen->force==1);write(profile()->powerInh[i],0);assert(waves[i].gen->force==0);}
 assert(Mock::regs[1]==3);write(37,NAN);assert(Mock::regs[1]==3);
 // Fault-status and configuration corruption latch off, never auto-retry.
 write(37,1);Mock::driver[0][0]=1;run(1000);assert(state==State::Fault&&EngineData::instance().hardwareReady&&recoverableFault);
 assert(Mock::regs[1]==3&&waves[0].gen->force==0);
 run(500);write(37,1);assert(state==State::Fault&&Mock::regs[1]==3);
 Mock::persistentFault=true;assert(!acknowledgeFault()&&faulted()&&Mock::regs[1]==3);Mock::persistentFault=false;
 assert(acknowledgeFault()&&ready()&&Mock::regs[1]==3);
 reset();begin(true);run(300);Mock::driver[0][0]=1;run(1000);Mock::i2cFail=true;assert(!acknowledgeFault());
 reset();begin(true);run(300);assert(ready());clockMs+=76;checkDeadline();assert(state==State::Fault);run(100);assert(state==State::Fault);
 reset();Mock::i2cFail=true;begin(true);assert(state==State::Fault&&Mock::gpio[45]==LOW);
 reset();begin(false);assert(state==State::Fault&&Mock::spiWrites==0);
 reset();begin(true);run(300);assert(ready());Mock::i2cFail=true;write(37,1);assert(state==State::Fault&&waves[0].gen->force==0);
 reset();begin(true);run(300);assert(ready());Mock::driver[1][2]=0;run(1000);assert(state==State::Fault);
 reset();Config::controlLoopHz=50;begin(true);assert(state==State::Fault);Config::controlLoopHz=400;
 reset();begin(true);run(300);service(false);assert(state==State::Fault);
 reset();Mock::readCorrupt=true;begin(true);assert(state==State::Fault);
 // STOP cancels an in-flight carrier preload; later service cannot enable it.
 reset();begin(true);run(300);write(37,.4f);assert(waves[0].pending);write(37,0);run(30);
 assert(!waves[0].pending&&Mock::regs[1]==3&&waves[0].demand==0);
 // Acknowledgement preserves all-off; repeated requests do not write CLR_FLT again.
 Mock::driver[0][0]=1;run(1000);assert(recoverableFault);
 Config::controlLoopHz=50;assert(!acknowledgeFault());Config::controlLoopHz=400;
 assert(acknowledgeFault());const int writesAfterAck=Mock::spiWrites;
 assert(acknowledgeFault()&&Mock::spiWrites==writesAfterAck);run(100);assert(Mock::regs[1]==3);
 // Even a clear request arriving after a stall cannot revive the heartbeat.
 reset();begin(true);run(300);Mock::driver[0][0]=1;run(1000);assert(recoverableFault);
 clockMs+=76;assert(!acknowledgeFault()&&!recoverableFault&&Mock::gpio[45]==LOW);
 run(100);assert(faulted()&&!ready()&&!acknowledgeFault());
 // Configuration that stalls must never authorize a pending power command.
 reset();begin(true);run(255);Mock::transactionDelayMs=5;run(5);
 assert(faulted()&&!ready()&&Mock::gpio[45]==LOW&&Mock::regs[1]==3);
 // Hardware reset/sleep clears driver registers; boot must configure both again.
 reset();begin(true);run(300);assert(ready()&&Mock::spiWrites==10);
 // A stall during the recovery transaction must not restore Ready.
 reset();begin(true);run(300);Mock::driver[0][0]=1;run(1000);assert(recoverableFault);
 Mock::transactionDelayMs=5;assert(!acknowledgeFault()&&!recoverableFault&&Mock::gpio[45]==LOW);
 // A disconnected/pulled-high SPI bus is not a recoverable overcurrent.
 reset();begin(true);run(300);for(auto& driver:Mock::driver)for(auto& reg:driver)reg=0x7ff;
 run(1000);assert(faulted()&&!recoverableFault);
 assert(strstr(faultReason(),"Driver 1 communication: register 0x02 read 0x7FF, expected 0x0A0"));
 // Brake defaults keep the low-side enabled at zero; Coast inhibits it.
 reset();begin(true);run(300);
 for(int i=0;i<6;i++)HardwareConfig::channelRegistry.outputs[i].pwmZeroMode=0;
 for(int i=0;i<6;i++)write(profile()->powerInh[i],0);
 assert(Mock::regs[1]==255);for(auto& w:waves)assert(w.zeroBraking&&w.gen->force==0);
 write(37,.4f);assert(waves[0].pending&&!(Mock::regs[1]&4));
 write(37,0);assert(!waves[0].pending&&waves[0].zeroBraking&&(Mock::regs[1]&4));
 run(30);assert(waves[0].gen->force==0&&waves[0].zeroBraking);
 HardwareConfig::channelRegistry.outputs[0].pwmZeroMode=1;write(37,0);assert(!(Mock::regs[1]&4));
 HardwareConfig::channelRegistry.outputs[0].pwmZeroMode=0;write(37,0);assert(Mock::regs[1]&4);
 write(37,NAN);assert(!(Mock::regs[1]&4)); // invalid demand cannot energize even a brake
 Mock::driver[0][0]=1;run(1000);assert(faulted()&&Mock::regs[1]==3&&!resetRequired());
 assert(acknowledgeFault());run(20);assert(Mock::regs[1]==3); // no implicit rearm at clear
 write(37,0);assert(Mock::regs[1]&4);clockMs+=76;checkDeadline();assert(faulted()&&Mock::regs[1]==3);
 assert(resetRequired()&&strstr(faultReason(),"76 ms"));
 // A profile declaring DRV8353S must read back the no-shunt config on both chips.
 reset();PcbProfileManager::catalog()->powerUsesDrv8353s=true;begin(true);run(300);
 assert(faulted()&&!ready()&&Mock::regs[1]==3);
 reset();PcbProfileManager::catalog()->powerUsesDrv8353s=true;Mock::csaPresent=true;begin(true);run(300);
 assert(ready()&&!resetRequired()&&Mock::spiWrites==12&&Mock::unsafeConfig==0);
 for(auto& chip:Mock::driver)assert(chip[5]==0x321&&chip[6]==0x2A3);
 write(37,1);Mock::driver[0][0]=1;run(1000);assert(faulted()&&recoverableFault&&Mock::regs[1]==3);
 assert(acknowledgeFault()&&ready());
 Mock::driver[1][6]&=~0x20;run(1000);assert(faulted()&&!recoverableFault&&Mock::regs[1]==3);
 // Every routine step releases both selects. A fault in either status
 // register still stops the outputs in the very same service call.
 reset();PcbProfileManager::catalog()->powerUsesDrv8353s=true;Mock::csaPresent=true;
 begin(true);run(260);assert(ready());run(395);assert(pollStep==0);
 for(int n=1;n<=7;n++){
   run(5);assert(ready() && pollStep==n%7 && (Mock::regs[1]&3)==3);
 }
 assert(pollChip==1);Mock::driver[1][1]=0x40;run(365);assert(ready());run(5);
 assert(faulted() && recoverableFault && Mock::regs[1]==3);
 // A partially allocated timer must not make a repeated attach appear successful.
 waves[0]=Wave{};mcpwmMapped[37]=false;mcpwmFailure=true;assert(!attach(37,frequency));mcpwmFailure=false;assert(!attach(37,frequency));
 // Unsigned deadline arithmetic remains correct across millis rollover.
 assert(!Drv8350Protocol::deadlineMissed(20,0xfffffff0));assert(Drv8350Protocol::deadlineMissed(100,0xfffffff0));
 PcbProfileManager::enabled=false;Mock::gpio[45]=HIGH;const int heartbeatBefore=Mock::gpio[45];
 begin(true);service(true);write(37,1);assert(!active()&&ready()&&!faulted()&&Mock::gpio[45]==heartbeatBefore);
 std::cout<<"PASS real PCB backend: safe initialization, both driver readbacks, 6 MCPWM channels, phase enables, fault and I2C failures, deadline latch\n";
}
