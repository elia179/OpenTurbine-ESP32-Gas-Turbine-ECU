#include <Arduino.h>
#include <cassert>
#include <iostream>
using std::max;
using std::min;
using std::isfinite;
static constexpr int INPUT = 0, INPUT_PULLUP = 2, LOW = 0;
inline void pinMode(int, int) {}
inline int digitalRead(int) { return 1; }
#include "../../src/hal/i2c/I2CDeviceManager.h"
#include "fakes/PcbProfileState.h"
#if defined(OT_PLATFORM_ESP32S3)
namespace PcbPowerStage { bool parkControlExpander(){return true;} }
#endif

void PcbProfileManager::begin() {
    static Catalog board;
    board.devices=new Device[1];board.deviceCount=1;board.devices[0].address=0x20;
    board.ports=new Port[6];board.portCount=1;board.ports[0].modeCount=1;
    auto& mode=board.ports[0].modes[0];mode.gpio=35;mode.pullDeviceIndex=0;mode.pullChannel=0;mode.pullActiveHigh=false;
    board.hasStatusLed=board.hasFaultLed=true;
    board.statusLedDeviceIndex=board.faultLedDeviceIndex=0;
    board.statusLedChannel=6;board.faultLedChannel=7;
    board.statusLedActiveHigh=board.faultLedActiveHigh=false;
    _catalog=&board;_state=State::Valid;
}

static void tick(unsigned ms) {
    for (unsigned t=0; t<ms; t+=2) {
        fakeMillisClock() += 2;
        I2CDeviceManager::tick(false);
    }
}
static bool read(unsigned i, int expected) {
    float value; int32_t raw; uint32_t sequence, sampleMs;
    const bool valid = I2CDeviceManager::input(i, value, raw, sequence, sampleMs);
    if (valid) assert(raw == expected);
    return valid;
}
int main() {
    fakeMillisClock() = 1000;
    ChannelRegistry r;
    r.inputCount = r.outputCount = 1;
    auto& input = r.inputs[0];
    input.installed = true; input.driver = ChannelRegistry::I2cDigital;
    input.i2cAddress = 0x20; input.deviceChannel = 0; input.activeHigh = true;
    auto& output = r.outputs[0];
    output.installed = true; output.driver = ChannelRegistry::I2cRelay;
    output.i2cAddress = 0x20; output.deviceChannel = 1; output.safeDemand = 0;
    Wire.tcaPresent = true;
    Wire.tcaFailRegister = 3; // ACKs its address/latch, but rejects direction setup.
    I2CDeviceManager::begin(true,21,22,-1,100000,r);
    assert(!I2CDeviceManager::writeOutput(output,1));
    assert(!I2CDeviceManager::channelAvailable(output));
    Wire.tcaFailRegister = -1;
    assert(I2CDeviceManager::writeOutput(output,1));
    assert(Wire.tca[3] == 0xFD && Wire.tca[1] == 2 && Wire.tca[2] == 0);
    tick(10); assert(read(0,1));
    // A mixed inventory must not jump to the first input when an 8-bit
    // counter wraps. Check the actual published samples across multiple wraps.
    r.inputCount=5;
    r.inputs[2]=input; r.inputs[2].deviceChannel=2;
    r.inputs[4]=input; r.inputs[4].deviceChannel=3;
    I2CDeviceManager::begin(true,21,22,-1,100000,r);
    tick(10);
    int last=-1;
    for(unsigned n=0;n<600;n++){
        tick(2);
        int updated=-1;
        for(int j=0;j<3;j++){
            float v; int32_t raw; uint32_t seq,at;
            assert(I2CDeviceManager::input(j*2,v,raw,seq,at));
            if(at==millis()){assert(updated==-1);updated=j;}
        }
        assert(updated>=0 && (last<0 || updated==(last+1)%3));
        last=updated;
    }
    r.inputCount=1;
    // An ACK on a changing latch is not proof of output direction. A
    // blinking indicator sharing the expander must not defer verification.
    fakeMillisClock() += 300;
    assert(I2CDeviceManager::writeOutput(output,1));
    Wire.tca[3]=255;
    for(unsigned n=0;n<4;n++){
        fakeMillisClock() += 60;
        assert(I2CDeviceManager::writeOutput(output,n&1));
    }
    fakeMillisClock() += 60;
    assert(!I2CDeviceManager::writeOutput(output,0));
    assert(!I2CDeviceManager::channelAvailable(output));
    assert(I2CDeviceManager::writeOutput(output,1));
    // Peripheral resets without vanishing from the bus: the old code happily
    // ACKed every relay write while the output stayed an input indefinitely.
    Wire.tca[3] = 255; Wire.tca[1] = 255;
    fakeMillisClock() += 300;
    assert(!I2CDeviceManager::writeOutput(output,1));
    assert(!I2CDeviceManager::channelAvailable(output));
    assert(I2CDeviceManager::writeOutput(output,1));
    assert(Wire.tca[3] == 0xFD && Wire.tca[1] == 2);
    std::cout << "TCA9554 failed-setup retry, safe direction/latch, polarity and reset recovery passed\n";

    r.outputCount = 0; r.inputCount = 2;
    for (unsigned i=0; i<2; ++i) {
        auto& c=r.inputs[i];
        c.installed=true; c.driver=ChannelRegistry::I2cAnalog;
        c.i2cAddress=0x10; c.deviceChannel=i+2;
        c.minValue=0; c.maxValue=4095; c.filterAlpha=1;
    }
    Wire = FakeWire{}; Wire.tlaPresent=true;
    Wire.tla[5]=255; Wire.tla[3]=7; Wire.tla[0x10]=1; Wire.tla[2]=0x80;
    I2CDeviceManager::begin(true,21,22,-1,100000,r);
    tick(50);
    assert(Wire.tla[5]==0 && Wire.tla[3]==0 && Wire.tla[0x10]==0 && Wire.tla[2]==0x10);
    assert(Wire.tlaCalibrationRequests==1 && !(Wire.tla[1]&2));
    // A selected-channel change can expose an old latched result. Every
    // published value must carry its own ID, including alternating channels.
    for(unsigned i=0; i<40; ++i) { tick(2); read(0,1500); read(1,2000); }
    // Eight inputs at 100 Hz with a retained conversion on each mux switch.
    // Each input must deliver its own sample within two passes per channel.
    {
        ChannelRegistry full;
        full.inputCount=8;
        for(unsigned j=0;j<8;++j){
            full.inputs[j]=r.inputs[0];full.inputs[j].deviceChannel=j;
        }
        Wire=FakeWire{}; Wire.tlaPresent=true;
        I2CDeviceManager::begin(true,21,22,-1,100000,full);
        unsigned seen=0;
        for(unsigned n=0;n<40;++n){
            fakeMillisClock()+=10;
            I2CDeviceManager::tick(false);
            for(unsigned j=0;j<8;++j){
                float v; int32_t raw; uint32_t seq,at;
                if(I2CDeviceManager::input(j,v,raw,seq,at) && at==millis()){
                    assert(raw==Wire.tlaSamples[j]);
                    if(n>=24)seen|=1U<<j;
                }
            }
        }
        assert(seen==255);
        // Keep returning channel 0 for channel 2. A separate digital input
        // still needs service even when every ADC retry is rejected.
        full.inputCount=2;
        full.inputs[0].deviceChannel=2;
        full.inputs[1].driver=ChannelRegistry::I2cDigital;
        full.inputs[1].i2cAddress=0x20;
        full.inputs[1].deviceChannel=0;
        Wire=FakeWire{}; Wire.tlaPresent=Wire.tcaPresent=true;
        I2CDeviceManager::begin(true,21,22,-1,100000,full);
        unsigned digitalSamples=0;
        for(unsigned n=0;n<40;++n){
            Wire.tlaPreviousChannel=0; Wire.tlaStale=true;
            tick(2);
            float v; int32_t raw; uint32_t seq,at;
            assert(!I2CDeviceManager::input(0,v,raw,seq,at));
            if(I2CDeviceManager::input(1,v,raw,seq,at) && at==millis()) ++digitalSamples;
        }
        assert(digitalSamples>=12);
        Wire=FakeWire{}; Wire.tlaPresent=true;
        I2CDeviceManager::begin(true,21,22,-1,100000,r);
    }
    // Discovery remains bounded but must keep publishing assigned inputs
    // throughout the 17-address sweep instead of pausing them for 34 ms.
    r.inputCount=1;tick(20);I2CDeviceManager::requestScan();
    uint32_t previousSeq=0,previousSample=millis();unsigned fresh=0,maxGap=0;
    float sampleValue;int32_t sampleRaw;uint32_t sampleSeq,sampleMs;
    I2CDeviceManager::input(0,sampleValue,sampleRaw,previousSeq,previousSample);
    for(unsigned step=0;step<50;step++){
        fakeMillisClock()+=2;I2CDeviceManager::tick(true);
        if(I2CDeviceManager::input(0,sampleValue,sampleRaw,sampleSeq,sampleMs)&&sampleSeq!=previousSeq){
            maxGap=std::max(maxGap,unsigned(sampleMs-previousSample));previousSample=sampleMs;previousSeq=sampleSeq;++fresh;
        }
    }
    std::cerr<<"discovery samples="<<fresh<<" max_gap_ms="<<maxGap<<std::endl;
    if(fresh<15||maxGap>12)return 2;
    r.inputCount=2;
    Wire.tla[2]=0; // reset removes the appended ID; driver must recover it.
    tick(50); assert(Wire.tla[2]==0x10);
    // Calibration coverage must not cap a physical pressure, while operator
    // curves retain saturation at their saved endpoint commands.
    for(unsigned i=0;i<2;i++) {
        auto& c=r.inputs[i];c.calibrationPointCount=2;
        c.calibrationRaw[0]=200;c.calibrationRaw[1]=1000;
        c.calibrationValue[0]=i?.2f:0;c.calibrationValue[1]=i?.8f:1.6f;
        std::strcpy(c.role,i?"operator":"pressure");
    }
    Wire=FakeWire{};Wire.tlaPresent=true;
    I2CDeviceManager::begin(true,21,22,-1,100000,r);tick(100);
    for(unsigned i=0;i<2;i++) {
        float v;int32_t raw;uint32_t seq,ms;
        assert(I2CDeviceManager::input(i,v,raw,seq,ms));
        assert(raw==1500+500*(int)i);
        assert(std::fabs(v-(i?.8f:2.6f))<.001f);
        r.inputs[i].calibrationPointCount=0;
    }
    std::cout << "TLA2528 retained-configuration recovery, channel-ID isolation, reset recovery, physical extrapolation and operator saturation passed\n";

    r.inputCount = 1;
    auto& analog = r.inputs[0];
    analog.deviceChannel = 0; analog.minValue = 100; analog.maxValue = 4000;
    analog.filterAlpha = 0.2f; analog.analogMvPerUnit = 1;
    std::strcpy(analog.role,"pressure");
    Wire = FakeWire{}; Wire.tlaPresent = true; Wire.tlaSamples[0] = 1000;
    I2CDeviceManager::begin(true,21,22,-1,100000,r); tick(20);
    auto valueAt = [&](int counts) {
        float value; int32_t raw; uint32_t seq, ms;
        assert(I2CDeviceManager::input(0,value,raw,seq,ms));
        assert(std::fabs(value-counts*3300.0f/4095.0f)<0.01f);
    };
    valueAt(1000);
    Wire.tlaSamples[0] = 4095; tick(2); assert(!read(0,4095));
    Wire.tlaSamples[0] = 2000; tick(2); valueAt(2000);
    Wire.tlaSamples[0] = 1000; tick(2); valueAt(1800);
    fakeMillisClock() += 510; assert(!read(0,1000));
    Wire.tlaSamples[0] = 3000; tick(2); valueAt(3000);
    Wire=FakeWire{};Wire.tlaPresent=true;Wire.tlaCalibrationStuck=true;
    I2CDeviceManager::begin(true,21,22,-1,100000,r);tick(120);
    assert(!read(0,1000));assert(Wire.tlaCalibrationRequests>=1);
    Wire.tlaCalibrationStuck=false;I2CDeviceManager::requestScan();tick(100);
    assert(read(0,500));
    std::cout << "TLA2528 invalid range rejection, healthy smoothing and stale filter recovery passed\n";
    {
        JsonDocument config;
        auto channel = config["inputs"].to<JsonArray>().add<JsonObject>();
        channel["id"] = "pot"; channel["name"] = "Throttle";
        channel["role"] = "operator"; channel["purpose"] = "throttle";
        channel["driver"] = ChannelRegistry::I2cAnalog;
        channel["i2c_address"] = 0x10; channel["device_channel"] = 0;
        channel["min"] = 100; channel["max"] = 4000;
        ChannelRegistry positions;
        assert(positions.fromJson(config.as<JsonObjectConst>()));
        assert(positions.inputs[0].filterAlpha == 0.4f);
        Wire = FakeWire{}; Wire.tlaPresent = true; Wire.tlaSamples[0] = 1000;
        I2CDeviceManager::begin(true,21,22,-1,100000,positions); tick(20);
        Wire.tlaSamples[0] = 1100; tick(2);
        float filtered; int32_t raw; uint32_t seq, ms;
        assert(I2CDeviceManager::input(0,filtered,raw,seq,ms));
        assert(raw == 1100 && std::fabs(filtered - 940.0f/3900.0f) < 0.001f);
        Wire.tlaSamples[0] = 100; tick(2);
        assert(I2CDeviceManager::input(0,filtered,raw,seq,ms) && filtered == 0.0f);
        positions.inputs[0].filterAlpha = 1.0f;
        JsonDocument saved;
        positions.toJson(saved.to<JsonObject>());
        assert(positions.fromJson(saved.as<JsonObjectConst>()) && positions.inputs[0].filterAlpha == 1.0f);
    }
    // Pot calibration has command deadbands at its physical endpoints. They
    // must remain usable on an external ADC too, including reversed wiring.
    for (const char* purpose : {"throttle", "idle"}) {
        std::strcpy(analog.role,"operator"); std::strcpy(analog.purpose,purpose);
        analog.minValue=41; analog.maxValue=4013; analog.inverted=true;
        analog.filterAlpha=1;
        Wire=FakeWire{}; Wire.tlaPresent=true;
        I2CDeviceManager::begin(true,21,22,-1,100000,r); tick(20);
        for (int counts : {4095,4013,2027,41,0}) {
            Wire.tlaSamples[0]=counts; tick(6);
            float value; int32_t raw; uint32_t sequence, sampleMs;
            assert(I2CDeviceManager::input(0,value,raw,sequence,sampleMs));
            assert(raw==counts);
            const float expected=1.0f-constrain((counts-41)/3972.0f,0.0f,1.0f);
            assert(std::fabs(value-expected)<0.0001f);
        }
        analog.minValue=0; analog.maxValue=4095; analog.inverted=false;
        // A short bad reading keeps the last good position, a lasting one is a fault.
        Wire.tlaSamples[0]=4095; tick(6); assert(read(0,0));
        tick(110); assert(!read(0,4095));
        Wire.tlaSamples[0]=0; tick(6); assert(read(0,0));
        Wire.tlaSamples[0]=4095; tick(20); assert(read(0,0));
        Wire.tlaSamples[0]=10; tick(6); assert(read(0,10));
        Wire.tlaSamples[0]=0; tick(6);
        analog.minValue=500; analog.maxValue=3500;
        tick(6); assert(read(0,0));
        tick(110); assert(!read(0,0));
    }
    std::cout << "TLA2528 throttle/idle deadbands, reversed mapping, raw endpoints and fault windows passed\n";
    for(const char* purpose:{"low_oil_switch","flame","ab_flame"}) {
        std::strcpy(analog.role,"generic");std::strcpy(analog.purpose,purpose);
        analog.minValue=0;analog.maxValue=4095;analog.digitalThresholdRaw=2048;analog.digitalHysteresisRaw=64;
        for(bool high:{false,true}) {
            analog.activeHigh=high;Wire=FakeWire{};Wire.tlaPresent=true;Wire.tlaSamples[0]=1000;
            I2CDeviceManager::begin(true,21,22,-1,100000,r);tick(20);
            auto logical=[&](int counts,bool physicalHigh){
                Wire.tlaSamples[0]=counts;tick(6);
                float value;int32_t raw;uint32_t seq,ms;
                assert(I2CDeviceManager::input(0,value,raw,seq,ms));
                assert(raw==counts&&value==(physicalHigh==high?1.0f:0.0f));
            };
            logical(1000,false);logical(3000,true);logical(2040,true);logical(1000,false);
        }
    }
    std::cout << "TLA2528 switch/flame inputs publish logical ON/OFF with polarity and threshold hysteresis before common contact filtering.\n";
    PcbProfileManager::begin();
    r.inputCount=1;r.outputCount=0;
    r.inputs[0].driver=ChannelRegistry::Pulse;r.inputs[0].pin=35;r.inputs[0].pullup=true;
    Wire=FakeWire{};Wire.tcaPresent=true;
    I2CDeviceManager::begin(true,4,5,-1,400000,r);
    assert(Wire.tca[3]==0x3E && Wire.tca[1]==0xC0);
    assert(I2CDeviceManager::writeIndicator(true,true));assert(Wire.tca[1]==0x40);
    assert(I2CDeviceManager::writeIndicator(false,true));assert(Wire.tca[1]==0);
    assert(I2CDeviceManager::writeIndicator(true,false));assert(Wire.tca[1]==0x80);
    r.inputs[0].pullup=false;
    I2CDeviceManager::begin(true,4,5,-1,400000,r);
    assert(Wire.tca[1]==0xC1);
    auto* board=const_cast<PcbProfileManager::Catalog*>(PcbProfileManager::catalog());
    board->hasPowerStage=true;
    board->portCount=6;const int pins[]={35,36,6,7,15,16};
    r.inputCount=6;
    for(int i=0;i<6;i++) {
        board->ports[i].modeCount=1;auto& mode=board->ports[i].modes[0];
        mode.gpio=pins[i];mode.pullDeviceIndex=0;mode.pullChannel=i;mode.pullActiveHigh=false;
        r.inputs[i]=ChannelRegistry::Channel{};r.inputs[i].installed=true;
        r.inputs[i].driver=i%2?ChannelRegistry::Digital:ChannelRegistry::Pulse;
        r.inputs[i].pin=pins[i];
    }
    for(unsigned mask=0;mask<64;mask++) {
        for(int i=0;i<6;i++)r.inputs[i].pullup=mask&(1U<<i);
        Wire.tcaWrites.clear();
        I2CDeviceManager::begin(true,4,5,-1,100000,r);
#if defined(OT_PLATFORM_ESP32S3)
        assert(Wire.tcaWrites.size()>=3);
        assert(Wire.tcaWrites[0].reg==1 && Wire.tcaWrites[0].value==255);
        assert(Wire.tcaWrites[1].reg==2 && Wire.tcaWrites[1].value==0);
        assert(Wire.tcaWrites[2].reg==3 && Wire.tcaWrites[2].value==0);
#endif
        assert(Wire.tca[3]==0 && Wire.tca[1]==(uint8_t)(0xC0|((~mask)&0x3F)));
        assert(I2CDeviceManager::writeIndicator(true,true));
        assert((Wire.tca[1]&0x3F)==((~mask)&0x3F));
    }
    std::cout << "PCB expander: all 64 combinations of six external pull-ups, active-low gates and LED isolation passed.\n";
}
