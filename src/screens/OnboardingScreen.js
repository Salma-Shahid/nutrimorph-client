import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  SafeAreaView,
  ActivityIndicator,
  StyleSheet,
} from "react-native";
import { Alert } from "../components/AppDialog";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "../store/useAuthStore";
import { getThemeColors } from "../theme/colors";

const TOTAL_STEPS = 10;

export default function OnboardingScreen() {
  const { theme, user, updateProfile, isLoading } = useAuthStore();
  const colors = getThemeColors(theme || "dark");

  // Wizard Steps State (Total 10 Steps)
  const [currentStep, setCurrentStep] = useState(1);

  // Form Data States
  const [language, setLanguage] = useState("English");
  const [name, setName] = useState(
    user?.isOnboarded || user?.isOnboardingCompleted ? user?.name || "" : "",
  );
  const [gender, setGender] = useState("male");
  const [age, setAge] = useState("25");

  // Height Unit Toggle State ('cm' or 'ft')
  const [heightUnit, setHeightUnit] = useState("cm");
  const [heightCm, setHeightCm] = useState("170");
  const [heightFeet, setHeightFeet] = useState("5");
  const [heightInches, setHeightInches] = useState("7");

  const [weight, setWeight] = useState("70");
  const [targetWeight, setTargetWeight] = useState("65");
  const [goal, setGoal] = useState("weight_loss");
  const [activityLevel, setActivityLevel] = useState("Lightly active");
  const [preferredMealsCount, setPreferredMealsCount] = useState(4);
  const [medicalCondition, setMedicalCondition] = useState("None");
  const [dailyCalories, setDailyCalories] = useState(2000);
  const [calculatedBmi, setCalculatedBmi] = useState("22.4");

  const handleNextStep = () => {
    if (currentStep === 2 && !name.trim() && !user?.name) {
      Alert.alert("Validation Error", "Please enter your name.");
      return;
    }

    if (currentStep === 9) {
      handleCalculateTargets();
      return;
    }

    if (currentStep < TOTAL_STEPS) {
      setCurrentStep(currentStep + 1);
    }
  };

  const handlePrevStep = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
    }
  };

  const handleCalculateTargets = () => {
    let finalHeight = parseFloat(heightCm);
    if (heightUnit === "ft") {
      const ft = parseFloat(heightFeet) || 0;
      const inch = parseFloat(heightInches) || 0;
      finalHeight = Math.round((ft * 12 + inch) * 2.54);
    }

    const numAge = Number(age);
    const numWeight = Number(weight);
    const numTargetWeight = Number(targetWeight);

    if (
      !Number.isFinite(numAge) ||
      !Number.isFinite(numWeight) ||
      !Number.isFinite(numTargetWeight) ||
      !Number.isFinite(finalHeight) ||
      numAge <= 0 ||
      numWeight <= 0 ||
      numTargetWeight <= 0 ||
      finalHeight <= 0
    ) {
      Alert.alert(
        "Validation Error",
        "Enter valid positive values for age, height, and both weights.",
      );
      return;
    }

    const activityMultipliers = {
      "Not very active": 1.2,
      "Lightly active": 1.375,
      Active: 1.55,
      "Very active": 1.725,
    };
    let bmr = 10 * numWeight + 6.25 * finalHeight - 5 * numAge;
    bmr += gender === "male" ? 5 : -161;

    let targetCaloriesCalc = Math.round(
      bmr * (activityMultipliers[activityLevel] || 1.375),
    );
    if (goal === "weight_loss") targetCaloriesCalc -= 500;
    else if (goal === "muscle_gain") targetCaloriesCalc += 300;
    targetCaloriesCalc = Math.max(1200, targetCaloriesCalc);

    setDailyCalories(targetCaloriesCalc);
    const heightInMeters = finalHeight / 100;
    setCalculatedBmi(
      (numWeight / (heightInMeters * heightInMeters)).toFixed(1),
    );
    setCurrentStep(10);
  };

  const handleCompleteOnboarding = async () => {
    try {
      const finalHeight =
        heightUnit === "ft"
          ? Math.round(
              ((parseFloat(heightFeet) || 0) * 12 +
                (parseFloat(heightInches) || 0)) *
                2.54,
            )
          : Number(heightCm);
      const calories = Number(dailyCalories);
      const profileData = {
        language,
        name: name.trim() || user?.name || "",
        age: Number(age),
        gender,
        weight: Number(weight),
        height: finalHeight,
        targetWeight: Number(targetWeight),
        fitnessGoal: goal,
        activityLevel,
        preferredMealsCount,
        dailyCalories: calories,
        dailyCalorieTarget: calories,
        proteinTarget: Math.round((calories * 0.3) / 4),
        carbsTarget: Math.round((calories * 0.4) / 4),
        fatsTarget: Math.round((calories * 0.3) / 9),
        medicalCondition: medicalCondition || "None",
        bmi: Number(calculatedBmi),
        isOnboarded: true,
        isOnboardingCompleted: true,
      };
      const result = await updateProfile(profileData);

      if (!result?.success) {
        Alert.alert(
          "Save Failed",
          result?.message || "Could not save health profile.",
        );
      }
    } catch (error) {
      console.error("Error completing onboarding:", error);
      Alert.alert("Save Failed", "Could not complete onboarding.");
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Progress Bar Header */}
      <View style={styles.progressContainer}>
        {Array.from({ length: TOTAL_STEPS }).map((_, index) => (
          <View
            key={index}
            style={[
              styles.progressBarSegment,
              { backgroundColor: colors.border },
              index + 1 <= currentStep && { backgroundColor: colors.primary },
            ]}
          />
        ))}
      </View>
      <View style={{ alignItems: "center", marginTop: 16 }}>
        <Ionicons
          name={
            [
              "globe-outline",
              "person-outline",
              "body-outline",
              "calendar-outline",
              "resize-outline",
              "scale-outline",
              "flag-outline",
              "pulse-outline",
              "restaurant-outline",
              "checkmark-done-outline",
            ][currentStep - 1]
          }
          size={26}
          color={colors.primary}
        />
        <Text style={{ color: colors.textSecondary, marginTop: 4 }}>
          Step {currentStep} of {TOTAL_STEPS}
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Step 1: Language Selection */}
        {currentStep === 1 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              Select Language
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              The NutriMorph closed beta is available in English.
            </Text>
            <View
              style={[
                styles.langListContainer,
                { backgroundColor: colors.cardBg, borderColor: colors.border },
              ]}
            >
              <View
                style={[
                  styles.langBtn,
                  {
                    backgroundColor: colors.glassGlow,
                    borderColor: colors.primary,
                  },
                ]}
              >
                <Ionicons
                  name="checkmark-circle"
                  size={20}
                  color={colors.primary}
                  style={{ marginRight: 10 }}
                />
                <Text style={[styles.optionText, { color: colors.text }]}>
                  English
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Step 2: User Name */}
        {currentStep === 2 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              What's Your Name? 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Let us personalize your experience
            </Text>
            <Text style={[styles.label, { color: colors.text }]}>
              Full Name
            </Text>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.inputBg,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              value={name}
              onChangeText={setName}
              placeholder="e.g. John Doe"
              placeholderTextColor={colors.textSecondary}
            />
          </View>
        )}

        {/* Step 3: Gender Selection */}
        {currentStep === 3 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              How Do You Identify? 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Used to calculate your precise BMR
            </Text>
            <View style={styles.row}>
              <TouchableOpacity
                style={[
                  styles.optionBtn,
                  {
                    backgroundColor: colors.inputBg,
                    borderColor: colors.border,
                  },
                  gender === "male" && {
                    backgroundColor: colors.glassGlow,
                    borderColor: colors.primary,
                  },
                ]}
                onPress={() => setGender("male")}
              >
                <Text style={[styles.optionText, { color: colors.text }]}>
                  Male 
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.optionBtn,
                  {
                    backgroundColor: colors.inputBg,
                    borderColor: colors.border,
                  },
                  gender === "female" && {
                    backgroundColor: colors.glassGlow,
                    borderColor: colors.primary,
                  },
                ]}
                onPress={() => setGender("female")}
              >
                <Text style={[styles.optionText, { color: colors.text }]}>
                  Female 
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Step 4: Age */}
        {currentStep === 4 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              How Old Are You? 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Enter your age in years
            </Text>
            <Text style={[styles.label, { color: colors.text }]}>
              Age (Years)
            </Text>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.inputBg,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              keyboardType="numeric"
              value={age}
              onChangeText={setAge}
              placeholder="e.g. 25"
              placeholderTextColor={colors.textSecondary}
            />
          </View>
        )}

        {/* Step 5: Height */}
        {currentStep === 5 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              How Tall Are You? 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Enter your height
            </Text>

            <View
              style={[
                styles.unitToggleRow,
                { backgroundColor: colors.inputBg },
              ]}
            >
              <TouchableOpacity
                style={[
                  styles.unitBtn,
                  heightUnit === "cm" && { backgroundColor: colors.primary },
                ]}
                onPress={() => setHeightUnit("cm")}
              >
                <Text
                  style={[
                    styles.unitBtnText,
                    { color: colors.textSecondary },
                    heightUnit === "cm" && { color: "#FFF" },
                  ]}
                >
                  Centimeters (cm)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.unitBtn,
                  heightUnit === "ft" && { backgroundColor: colors.primary },
                ]}
                onPress={() => setHeightUnit("ft")}
              >
                <Text
                  style={[
                    styles.unitBtnText,
                    { color: colors.textSecondary },
                    heightUnit === "ft" && { color: "#FFF" },
                  ]}
                >
                  Feet & Inches (ft/in)
                </Text>
              </TouchableOpacity>
            </View>

            {heightUnit === "cm" ? (
              <View>
                <Text style={[styles.label, { color: colors.text }]}>
                  Height (cm)
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.inputBg,
                      color: colors.text,
                      borderColor: colors.border,
                    },
                  ]}
                  keyboardType="numeric"
                  value={heightCm}
                  onChangeText={setHeightCm}
                  placeholder="e.g. 170"
                  placeholderTextColor={colors.textSecondary}
                />
              </View>
            ) : (
              <View style={styles.row}>
                <View style={styles.flex1}>
                  <Text style={[styles.label, { color: colors.text }]}>
                    Feet (ft)
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.inputBg,
                        color: colors.text,
                        borderColor: colors.border,
                      },
                    ]}
                    keyboardType="numeric"
                    value={heightFeet}
                    onChangeText={setHeightFeet}
                    placeholder="5"
                    placeholderTextColor={colors.textSecondary}
                  />
                </View>
                <View style={styles.flex1}>
                  <Text style={[styles.label, { color: colors.text }]}>
                    Inches (in)
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.inputBg,
                        color: colors.text,
                        borderColor: colors.border,
                      },
                    ]}
                    keyboardType="numeric"
                    value={heightInches}
                    onChangeText={setHeightInches}
                    placeholder="7"
                    placeholderTextColor={colors.textSecondary}
                  />
                </View>
              </View>
            )}
          </View>
        )}

        {/* Step 6: Weight & Target Weight */}
        {currentStep === 6 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              Weight Goals 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Track your current and target weight
            </Text>
            <Text style={[styles.label, { color: colors.text }]}>
              Current Weight (kg)
            </Text>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.inputBg,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              keyboardType="numeric"
              value={weight}
              onChangeText={setWeight}
              placeholderTextColor={colors.textSecondary}
            />
            <Text style={[styles.label, { color: colors.text }]}>
              Target Weight (kg)
            </Text>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.inputBg,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              keyboardType="numeric"
              value={targetWeight}
              onChangeText={setTargetWeight}
              placeholderTextColor={colors.textSecondary}
            />
          </View>
        )}

        {/* Step 7: Fitness Goal */}
        {currentStep === 7 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              What's Your Fitness Goal? 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Select your primary target
            </Text>
            {[
              { id: "weight_loss", label: "Weight Loss " },
              { id: "maintain", label: "Maintain Weight " },
              { id: "muscle_gain", label: "Muscle Gain " },
            ].map((item) => (
              <TouchableOpacity
                key={item.id}
                style={[
                  styles.goalBtn,
                  {
                    backgroundColor: colors.inputBg,
                    borderColor: colors.border,
                  },
                  goal === item.id && {
                    backgroundColor: colors.glassGlow,
                    borderColor: colors.primary,
                  },
                ]}
                onPress={() => setGoal(item.id)}
              >
                <Text style={[styles.goalText, { color: colors.text }]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* Step 8: Activity Level & Routine */}
        {currentStep === 8 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              Activity Level & Routine 
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              How active is your daily routine?
            </Text>
            {["Not very active", "Lightly active", "Active", "Very active"].map(
              (act) => (
                <TouchableOpacity
                  key={act}
                  style={[
                    styles.goalBtn,
                    {
                      backgroundColor: colors.inputBg,
                      borderColor: colors.border,
                    },
                    activityLevel === act && {
                      backgroundColor: colors.glassGlow,
                      borderColor: colors.primary,
                    },
                  ]}
                  onPress={() => setActivityLevel(act)}
                >
                  <Text style={[styles.goalText, { color: colors.text }]}>
                    {act}
                  </Text>
                </TouchableOpacity>
              ),
            )}
          </View>
        )}

        {/* Step 9: Medical Condition Selection */}
        {currentStep === 9 && (
          <View>
            <Text style={[styles.title, { color: colors.primary }]}>
              Do You Have Any Medical Condition?
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Let us know if you have any medical condition that we should
              consider while customizing plans for you.
            </Text>

            <View style={{ gap: 10, marginVertical: 15 }}>
              {[
                { label: "None", desc: "" },
                { label: "Diabetes", desc: "" },
                { label: "Pre-Diabetes", desc: "" },
                { label: "Cholesterol", desc: "" },
                { label: "Hypertension", desc: "" },
                { label: "PCOS", desc: "" },
                { label: "Thyroid", desc: "" },
                { label: "Physical Injury", desc: "Sprains" },
              ].map((item) => (
                <TouchableOpacity
                  key={item.label}
                  style={[
                    styles.langBtn,
                    {
                      backgroundColor: colors.inputBg,
                      borderColor: colors.border,
                    },
                    medicalCondition === item.label && {
                      backgroundColor: colors.glassGlow,
                      borderColor: colors.primary,
                    },
                    {
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    },
                  ]}
                  onPress={() => setMedicalCondition(item.label)}
                >
                  <View>
                    <Text style={[styles.optionText, { color: colors.text }]}>
                      {item.label}
                    </Text>
                    {item.desc ? (
                      <Text
                        style={{ color: colors.textSecondary, fontSize: 11 }}
                      >
                        {item.desc}
                      </Text>
                    ) : null}
                  </View>
                  <View
                    style={[
                      styles.radioCircle,
                      { borderColor: colors.border },
                      medicalCondition === item.label && {
                        backgroundColor: colors.primary,
                        borderColor: colors.primary,
                      },
                    ]}
                  />
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}

        {/* Step 10: Milestone Summary */}
        {currentStep === 10 && (
          <View style={{ flex: 1, paddingVertical: 10 }}>
            <Text
              style={[
                styles.title,
                { textAlign: "center", fontSize: 24, color: colors.primary },
              ]}
            >
              Almost there, {name || "User"}!
            </Text>
            <Text
              style={{
                color: colors.primary,
                textAlign: "center",
                marginBottom: 20,
                fontSize: 13,
                fontWeight: "600",
              }}
            >
              {targetWeight} Kg target is within reach 
            </Text>

            <View
              style={{
                height: 140,
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 16,
                justifyContent: "center",
                alignItems: "center",
                marginBottom: 20,
                padding: 15,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  width: "100%",
                  position: "absolute",
                  top: 15,
                  paddingHorizontal: 15,
                }}
              >
                <Text
                  style={{ color: "#EF4444", fontSize: 12, fontWeight: "bold" }}
                >
                  Current Weight{"\n"}
                  <Text style={{ color: colors.text }}>{weight} Kg</Text>
                </Text>
                <Text
                  style={{
                    color: colors.primary,
                    fontSize: 12,
                    fontWeight: "bold",
                    textAlign: "right",
                  }}
                >
                  Target Weight{"\n"}
                  <Text style={{ color: colors.text }}>
                    {targetWeight || 75} Kg
                  </Text>
                </Text>
              </View>

              <View
                style={{
                  width: "100%",
                  height: 2,
                  backgroundColor: colors.primary,
                  marginTop: 30,
                  position: "relative",
                }}
              >
                <View
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: 6,
                    backgroundColor: "#EF4444",
                    position: "absolute",
                    left: 20,
                    top: -5,
                  }}
                />
                <View
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: 6,
                    backgroundColor: colors.primary,
                    position: "absolute",
                    right: 20,
                    top: -5,
                  }}
                />
              </View>
              <Text
                style={{
                  color: colors.textSecondary,
                  fontSize: 11,
                  marginTop: 25,
                }}
              >
                80% of NutriMorph users maintain their weight loss successfully
              </Text>
            </View>

            <Text
              style={{
                color: colors.text,
                fontSize: 16,
                fontWeight: "bold",
                marginBottom: 10,
              }}
            >
              Your Journey Overview, {name || "User"}
            </Text>

            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <View
                style={{
                  width: "48%",
                  backgroundColor: colors.cardBg,
                  borderColor: colors.border,
                  borderWidth: 1,
                  padding: 14,
                  borderRadius: 12,
                }}
              >
                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                  Goal
                </Text>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 15,
                    fontWeight: "bold",
                    marginTop: 4,
                  }}
                >
                  {goal === "weight_loss"
                    ? "Weight Loss"
                    : goal === "muscle_gain"
                      ? "Muscle Gain"
                      : "Maintenance"}
                </Text>
              </View>
              <View
                style={{
                  width: "48%",
                  backgroundColor: colors.cardBg,
                  borderColor: colors.border,
                  borderWidth: 1,
                  padding: 14,
                  borderRadius: 12,
                }}
              >
                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                  Calories Budget
                </Text>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 15,
                    fontWeight: "bold",
                    marginTop: 4,
                  }}
                >
                  {dailyCalories} kcal
                </Text>
              </View>
              <View
                style={{
                  width: "48%",
                  backgroundColor: colors.cardBg,
                  borderColor: colors.border,
                  borderWidth: 1,
                  padding: 14,
                  borderRadius: 12,
                }}
              >
                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                  BMI Score
                </Text>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 15,
                    fontWeight: "bold",
                    marginTop: 4,
                  }}
                >
                  {calculatedBmi}
                </Text>
              </View>
              <View
                style={{
                  width: "48%",
                  backgroundColor: colors.cardBg,
                  borderColor: colors.border,
                  borderWidth: 1,
                  padding: 14,
                  borderRadius: 12,
                }}
              >
                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                  Water Intake
                </Text>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 15,
                    fontWeight: "bold",
                    marginTop: 4,
                  }}
                >
                  2000 ml
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Navigation Buttons Row */}
        <View style={styles.navRow}>
          {currentStep > 1 && (
            <TouchableOpacity
              style={[
                styles.backBtn,
                { backgroundColor: colors.cardBg, borderColor: colors.border },
              ]}
              onPress={handlePrevStep}
              disabled={isLoading}
            >
              <Text
                style={[styles.backBtnText, { color: colors.textSecondary }]}
              >
                Back
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[
              styles.submitBtn,
              { backgroundColor: colors.primary },
              currentStep === 1 && { flex: 1 },
            ]}
            onPress={
              currentStep === 10 ? handleCompleteOnboarding : handleNextStep
            }
            disabled={isLoading}
          >
            {isLoading ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <Text style={styles.submitBtnText}>
                {currentStep === 9
                  ? "Calculate Target"
                  : currentStep === 10
                    ? "Get Started "
                    : "Continue"}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
  },
  progressContainer: {
    flexDirection: "row",
    gap: 4,
    marginVertical: 15,
  },
  progressBarSegment: {
    flex: 1,
    height: 4,
    borderRadius: 2,
  },
  content: {
    paddingBottom: 40,
  },
  title: {
    fontSize: 24,
    fontWeight: "bold",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    marginBottom: 20,
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    marginBottom: 6,
    marginTop: 10,
  },
  input: {
    height: 50,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 15,
    fontSize: 16,
    marginBottom: 15,
  },
  row: {
    flexDirection: "row",
    gap: 10,
  },
  flex1: {
    flex: 1,
  },
  optionBtn: {
    flex: 1,
    padding: 20,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  optionText: {
    fontSize: 16,
    fontWeight: "600",
  },
  langListContainer: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  langBtn: {
    padding: 15,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  unitToggleRow: {
    flexDirection: "row",
    borderRadius: 10,
    padding: 4,
    marginBottom: 20,
  },
  unitBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    borderRadius: 8,
  },
  unitBtnText: {
    fontWeight: "600",
    fontSize: 13,
  },
  goalBtn: {
    padding: 18,
    borderWidth: 1,
    borderRadius: 12,
    marginBottom: 12,
  },
  goalText: {
    fontSize: 16,
    fontWeight: "600",
  },
  radioCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
  },
  navRow: {
    flexDirection: "row",
    gap: 12,
    marginTop: 20,
  },
  backBtn: {
    flex: 1,
    height: 50,
    borderWidth: 1,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  backBtnText: {
    fontWeight: "bold",
    fontSize: 16,
  },
  submitBtn: {
    flex: 2,
    height: 50,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  submitBtnText: {
    color: "#FFF",
    fontWeight: "bold",
    fontSize: 16,
  },
});
