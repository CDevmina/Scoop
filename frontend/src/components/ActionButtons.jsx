import PropTypes from "prop-types";
import { useNavigate } from "react-router-dom";

const ActionButtons = ({ selectedSeats, disabled, onBack, onContinue }) => {
  const navigate = useNavigate();

  return (
    <div className="mt-6 flex gap-3">
      <button
        className="btn-ghost flex-1"
        onClick={onBack || (() => navigate(-1))}
      >
        Back
      </button>
      <button
        className="btn-primary flex-[2]"
        disabled={selectedSeats.length === 0 || disabled}
        onClick={() => {
          if (onContinue) onContinue();
          navigate("/checkout");
        }}
      >
        Continue to payment
      </button>
    </div>
  );
};

ActionButtons.propTypes = {
  selectedSeats: PropTypes.array.isRequired,
  disabled: PropTypes.bool,
  onBack: PropTypes.func,
  onContinue: PropTypes.func,
};

export default ActionButtons;
