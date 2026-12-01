#include <Arduino.h>
#include <array>
#include <cassert>
#include <iostream>
constexpr int INPUT=0, OUTPUT=1, INPUT_PULLUP=2;
static std::array<int,49> pinModes{};
inline void pinMode(int pin,int mode) { pinModes.at(pin)=mode; }
bool fakePcntPadIsInput(int pin) { return pinModes.at(pin)!=OUTPUT; }
#include "../../src/hal/sensors/PCNTRpmSensor.h"
int main() {
 pinModes[4]=OUTPUT;
 PCNTRpmSensor sensor(4,1.0f,"N1");
 assert(!sensor.isHealthy());
 sensor.begin();assert(sensor.hardwareReady());
 fakePcntLastUnit->count=25;fakeMillisClock()=250;sensor.update();
 assert(sensor.getValue()==6000.0f);assert(sensor.sampleSequence()==1);
 assert(sensor.isHealthy());assert(pinModes[4]==INPUT);
 pinModes[18]=OUTPUT;sensor.begin(18,2.0f,INPUT_PULLUP);assert(fakePcntLiveUnits==1);
 fakePcntLastUnit->count=50;fakeMillisClock()+=250;sensor.update();
 assert(sensor.getValue()==6000.0f);assert(pinModes[18]==INPUT_PULLUP);
 PulseFlowTiming flow;
 const auto started=fakeMillisClock();
 for(uint32_t elapsed=20;elapsed<=5000;elapsed+=20){
  fakeMillisClock()=started+elapsed;
  fakePcntLastUnit->count=50+std::min(elapsed/1000,3U);
  sensor.update(&flow);
  assert(sensor.isHealthy());
  if(elapsed>=2000&&elapsed<=4000)assert(sensor.getValue()==30.0f);
 }
 assert(sensor.getValue()==0.0f&&sensor.accumulatedPulses()==53);
 // A normal stop from dense pulses is still a valid zero, with the count retained.
 for(uint32_t elapsed=5020;elapsed<=6800;elapsed+=20){
  fakeMillisClock()=started+elapsed;
  fakePcntLastUnit->count=53+std::min((elapsed-5000)/20,40U)*5;
  sensor.update(&flow);
  assert(sensor.isHealthy());
  if(elapsed==5640)assert(sensor.getValue()==7500.0f);
 }
 assert(sensor.getValue()==0.0f&&sensor.accumulatedPulses()==253);
 fakePcntFailAllocation=true;sensor.begin(4,1.0f);
 assert(!sensor.hardwareReady());assert(!sensor.isHealthy());assert(fakePcntLiveUnits==0);
 std::cout<<"PCNT GPIO behavior passed: pin reuse, shaft RPM, sparse and dense flow, healthy zero with retained count, and allocation failure.\n";
}
